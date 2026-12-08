const ANALYTICS_ORIGIN = "https://vistora-live-analytics.sumajaloka.workers.dev";
const SITE_ORIGIN = "https://vistora-live.pages.dev";
export async function forwardAnalytics(request, endpoint) {
  const incoming = new URL(request.url), target = new URL(endpoint, ANALYTICS_ORIGIN);
  target.search = incoming.search;
  const headers = new Headers(request.headers);
  headers.set("Origin", SITE_ORIGIN); headers.delete("host");
  const method = request.method.toUpperCase();
  const body = method === "GET" || method === "HEAD" ? undefined : await request.arrayBuffer();
  try {
    const upstream = await fetch(target, { method, headers, body, redirect: "error" });
    return new Response(upstream.body, { status: upstream.status, headers: {
      "content-type": upstream.headers.get("content-type") || "application/json; charset=utf-8",
      "cache-control": "no-store", "x-content-type-options": "nosniff"
    }});
  } catch {
    return Response.json({ ok: false, error: "analytics_service_unavailable" }, { status: 502, headers: { "cache-control": "no-store" } });
  }
}