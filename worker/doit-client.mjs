// S02 certification client. Live keys deliberately rejected until production gate.
const origin = 'https://pay.doit.id';
export function doitClient(env, transport = (...args) => globalThis.fetch(...args)) {
  const key = env.DOIT_API_KEY;
  if (env.DOIT_MODE !== 'sandbox' || !/^pb_test_\S+$/.test(key ?? '')) throw new Error('Doit sandbox configuration required');
  async function request(path, body, idem) {
    const headers = { Authorization: 'Bearer ' + key, Accept: 'application/json' };
    if (body !== undefined) {
      if (typeof idem !== 'string' || !idem.trim() || idem.length > 128 || /[^\x21-\x7e]/.test(idem)) throw new Error('Invalid idempotency key');
      headers['Content-Type'] = 'application/json';
      headers['Idempotency-Key'] = idem;
    }
    let response;
    try { response = await transport(origin + path, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(10000) }); } catch (cause) {
      const error = new Error('Doit transport failed');
      error.category = ['TimeoutError','AbortError'].includes(cause?.name) ? 'timeout' : 'transport';
      error.detail = /illegal invocation/i.test(String(cause?.message)) ? 'illegal-invocation' : /timeout.*not a function/i.test(String(cause?.message)) ? 'timeout-api-unavailable' : /network|dns|connect|tls|ssl/i.test(String(cause?.message)) ? 'network' : 'unclassified';
      throw error;
    }
    if (response.status >= 300 && response.status < 400) {
      const error = new Error('Doit redirect rejected');
      error.category = 'redirect'; error.status = response.status;
      throw error;
    }
    if (!response.ok) {
      const error = new Error('Doit HTTP ' + response.status);
      error.status = response.status;
      error.retryAfter = response.headers.get('Retry-After');
      throw error;
    }
    try { return await response.json(); } catch {
      const error = new Error('Doit response is not JSON');
      error.category = 'invalid-json';
      error.status = response.status;
      throw error;
    }
  }
  return {
    methods: () => request('/v1/methods'),
    getPayment(id) {
      if (typeof id !== 'string' || !/^pay_[A-Za-z0-9_-]+$/.test(id)) throw new Error('Invalid payment ID');
      return request('/v1/payments/' + encodeURIComponent(id));
    },
    createPayment({ amount, reference, expires_in = 3600, rail = 'transfer' }, idem) {
      if (!Number.isSafeInteger(amount) || amount < 1 || typeof reference !== 'string' || !/^FESPANG-SANDBOX-[A-Za-z0-9_-]{1,100}$/.test(reference) || !Number.isSafeInteger(expires_in) || expires_in < 60 || !['transfer','qris'].includes(rail)) throw new Error('Invalid sandbox payment');
      return request('/v1/payments', { amount, reference, expires_in, rail, ...(rail === 'transfer' ? { va_bank: 'bca' } : {}) }, idem);
    }
  };
}
