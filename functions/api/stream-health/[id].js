const HLS_WORKER = "https://vistora-live-hls.abdonarjah.workers.dev";

export async function onRequestGet({ params }) {
  const id = String(params.id || "");
  if (!/^[0-9]{1,12}$/.test(id)) {
    return Response.json({ error: "invalid_channel_id" }, {
      status: 400,
      headers: { "cache-control": "no-store" }
    });
  }

  try {
    const response = await fetch(HLS_WORKER + "/health?channel=" + encodeURIComponent(id), {
      headers: { accept: "application/json" },
      cache: "no-store"
    });
    const health = await response.json().catch(() => ({}));
    return Response.json({
      ok: response.ok,
      upstreamStatus: response.status,
      channelId: id,
      health
    }, {
      status: 200,
      headers: { "cache-control": "no-store" }
    });
  } catch (error) {
    return Response.json({
      ok: false,
      channelId: id,
      error: String(error?.message || error).slice(0, 180)
    }, {
      status: 200,
      headers: { "cache-control": "no-store" }
    });
  }
}
