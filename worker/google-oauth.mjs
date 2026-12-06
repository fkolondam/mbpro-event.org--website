const tokenEndpoint = 'https://oauth2.googleapis.com/token';

export async function googleAccessToken(env) {
  const {
    GOOGLE_OAUTH_CLIENT_ID: clientId,
    GOOGLE_OAUTH_CLIENT_SECRET: clientSecret,
    GOOGLE_OAUTH_REFRESH_TOKEN: refreshToken,
  } = env;
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('Missing Google OAuth credentials');
  }
  const request = new Request(tokenEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
    }).toString(),
    redirect: 'manual',
    signal: globalThis.AbortSignal?.timeout?.(10000),
  });
  const response = await fetch(request);
  if (!response.ok) throw new Error('Google OAuth refresh failed');
  const { access_token: token } = await response.json();
  if (typeof token !== 'string' || !token) throw new Error('Google returned no access token');
  return token;
}
