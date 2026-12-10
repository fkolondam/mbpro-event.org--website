import { handleDoitWebhook } from '../worker/doit-webhook.mjs';
export default {
  fetch(request, env) {
    if (new URL(request.url).pathname !== '/api/fespang/v1/payments/doit/webhook') return new Response(null,{status:404});
    return handleDoitWebhook(request,env);
  }
};