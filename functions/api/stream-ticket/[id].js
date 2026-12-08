const HLS_WORKER = "https://vistora-live-hls.abdonarjah.workers.dev";

export async function onRequestGet({ params }) {
  const id = String(params.id || "");
  if (!/^[0-9]{1,12}$/.test(id)) {
    return Response.json({ error: "invalid_channel_id" }, {
      status: 400,
      headers: { "cache-control": "no-store" }
    });
  }

  const url = new URL("/live/" + id + "/index.m3u8", HLS_WORKER);
  return Response.json({
    url: url.toString(),
    mode: "hls-aac",
    channelId: id
  }, {
    headers: {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    }
  });
}
