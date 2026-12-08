const CATALOG_WORKER = "https://jalokaahmed.vistora-edge.workers.dev";

const jsonHeaders = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff"
};

export async function onRequestGet({ request }) {
  const incoming = new URL(request.url);
  const page = Math.max(1, Math.min(10000, Number(incoming.searchParams.get("page") || 1)));
  const limit = Math.max(1, Math.min(250, Number(incoming.searchParams.get("limit") || 250)));
  const target = new URL("/public/catalog", CATALOG_WORKER);
  target.searchParams.set("page", String(page));
  target.searchParams.set("limit", String(limit));
  if (page === 1 && incoming.searchParams.get("refresh") === "1") {
    target.searchParams.set("refresh", "1");
  }

  try {
    const upstream = await fetch(target, {
      headers: { accept: "application/json" },
      redirect: "manual"
    });
    const body = await upstream.text();
    if (!upstream.ok) {
      return new Response(JSON.stringify({
        ok: false,
        error: "live_catalog_unavailable",
        status: upstream.status
      }), { status: upstream.status, headers: jsonHeaders });
    }
    return new Response(body, {
      status: 200,
      headers: {
        ...jsonHeaders,
        "cache-control": "private, max-age=20"
      }
    });
  } catch {
    return new Response(JSON.stringify({
      ok: false,
      error: "live_catalog_gateway_unavailable"
    }), { status: 502, headers: jsonHeaders });
  }
}
