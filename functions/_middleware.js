const ORIGIN = 'https://zest-bsoy.onrender.com';

const PROXY_PREFIXES = [
  '/api/',
  '/stream/',
  '/stream-hls/',
  '/stream-aac/',
];

function shouldProxy(pathname) {
  return pathname === '/ws' ||
    pathname === '/health' ||
    pathname === '/healthcheck' ||
    pathname === '/admin' ||
    pathname === '/admin/' ||
    PROXY_PREFIXES.some(prefix => pathname.startsWith(prefix));
}

export async function onRequest(context) {
  const { request } = context;
  const incoming = new URL(request.url);

  // Let Cloudflare Pages serve the built Vite assets directly from its CDN.
  if (!shouldProxy(incoming.pathname)) return context.next();

  const target = new URL(incoming.pathname + incoming.search, ORIGIN);
  const headers = new Headers(request.headers);
  headers.set('x-forwarded-host', incoming.host);
  headers.set('x-forwarded-proto', incoming.protocol.slice(0, -1));

  // Fetch preserves streaming responses. Cloudflare also supports forwarding
  // WebSocket upgrades through Workers/Pages to the existing Node chat server.
  const upstreamRequest = new Request(target, {
    method: request.method,
    headers,
    body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
    redirect: 'manual'
  });

  try {
    return await fetch(upstreamRequest);
  } catch (error) {
    return new Response(JSON.stringify({
      error: 'zest_origin_unavailable',
      detail: String(error?.message || error).slice(0, 180)
    }), {
      status: 502,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store'
      }
    });
  }
}
