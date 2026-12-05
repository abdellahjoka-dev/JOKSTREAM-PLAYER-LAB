# Zest — temporary public live-stream test

Zest is an isolated live-TV test site based on the JOKSTREAM channel-page design. It does not change the JOKSTREAM production site or its production Workers.

## Runtime architecture

- Browser → Zest Node service → Tuliprox catalogue.
- Browser → Zest signed playback ticket → Cloudflare Worker relay → Tuliprox stream.
- If the Worker stream relay fails at the network/5xx layer, the Zest server falls back to Tuliprox directly.
- Tuliprox remains the only system that authenticates to the original IPTV provider.
- Provider credentials stay in Render environment variables and are never sent to the browser.
- The catalogue is cached in the Zest process for 5 minutes (streams) and 15 minutes (categories); no D1/KV/R2 catalogue sync is required.
- The browser loads the catalogue in pages of 500 and keeps channel search/category filtering local.

## Playback

### Android / desktop

The default path is the previously validated MPEG-TS player using `mpegts.js`, with a jitter-tolerant buffer and no video re-encoding.

### iPhone / Safari

iPhone selects the HLS compatibility route. FFmpeg reads the Tuliprox MPEG-TS stream and creates a rolling `.m3u8` playlist with short TS segments. The default is remuxing:
- `-c:v copy`
- `-c:a copy` (when the source audio is already AAC)

This avoids video/audio re-encoding. If a particular channel does not carry AAC, set `HLS_AUDIO_CODEC=aac` to enable audio conversion for the HLS route. If a channel's video codec is not supported by Safari, `HLS_VIDEO_CODEC=libx264` can be tested, but it uses substantially more CPU and should not be enabled for broad public traffic without load tests.

HLS segments are temporary rolling files in the instance's temporary directory. They are deleted after the channel becomes idle; no permanent recording or R2 storage is used.

The existing verified AAC MPEG-TS route remains available as a separate compatibility mode. FFmpeg must be the system binary `/usr/bin/ffmpeg`; do not use `ffmpeg-static`.

## Live chat and WebSockets

- Each channel has its own WebSocket room.
- Nickname only; no user account is required.
- Presence counts connected chat viewers.
- Messages are limited in length/rate, and the in-memory room retains up to 100 messages for up to 24 hours.
- This is intentionally a single-instance test chat. Messages and counts reset if the Render service restarts, and they are not shared across multiple service instances.

## P2P beta

- P2P is opt-in and applies to HLS playback where hls.js is available.
- Uses `p2p-media-loader-hlsjs` and WebRTC DataChannels with public WSS trackers.
- Maximum 4 peers; 2 P2P segment downloads at a time; segment memory capped at 64 MiB.
- Upload sharing is a separate opt-in control. Weak/save-data connections default to receive-only when the browser exposes connection information.
- Normal HTTP HLS remains the fallback if no peers connect or a tracker is unavailable.
- Safari native HLS may bypass hls.js, so P2P is not available in that native playback path.
- WebRTC peers may see each other's public network IP addresses; the UI discloses this before enabling P2P.

P2P redistributes viewer upload capacity; it does not create bandwidth. Benefits depend on several people watching the same channel at the same time and on NAT/tracker connectivity.

## DNS, origin health and failover

- Render provides a stable hostname; dynamic DNS is not needed for the current deployment.
- `TULIPROX_BACKUP_BASE_URL` accepts comma-separated backup Tuliprox origins. Catalogue and stream requests try the primary origin and then backups after network errors or upstream 5xx responses.
- Cloudflare Worker relay is the preferred stream hop, with direct Tuliprox fallback.
- This is health-based failover, not rapid random IP rotation. If a future deployment uses changing origin IPs, Cloudflare DNS API updates can be added without changing the player.

## Environment variables

| Name | Purpose |
| --- | --- |
| `TULIPROX_BASE_URL` | Existing Tuliprox Render URL |
| `JOKSTREAM_LAB_USERNAME` / `JOKSTREAM_LAB_PASSWORD` | Tuliprox output account used by the Player Lab setup |
| `TULIPROX_USERNAME` / `TULIPROX_PASSWORD` | Alternative credential names |
| `JOKSTREAM_EDGE_ENGINE_URL` | Cloudflare test Worker URL |
| `JOKSTREAM_STREAM_SOURCE` | `worker` (default) or `direct` |
| `TULIPROX_BACKUP_BASE_URL` | Optional comma-separated backup origins |
| `STREAM_SIGNING_SECRET` | Stable secret for signed stream tickets |
| `FFMPEG_PATH` | Defaults to `/usr/bin/ffmpeg` |
| `MAX_HLS_SESSIONS` | Defaults to 2 distinct HLS channels per instance |
| `HLS_SEGMENT_SECONDS` | Defaults to 4 |
| `HLS_AUDIO_CODEC` | `copy` by default; `aac` for sources requiring audio conversion |
| `HLS_VIDEO_CODEC` | `copy` by default; `libx264` only if a source video codec needs conversion |

Never commit real credentials or stream URLs containing credentials.

## Render deployment

- Runtime: Node.js 22+
- Build: `npm install --no-audit --no-fund && npm run build`
- Start: `npm start`
- Health: `/healthcheck`
- The service needs the two Tuliprox output credential values copied from the existing Player Lab environment into the Zest service's environment. Do not enter the original provider account here.

## Test checklist before promotion

1. Confirm `/healthcheck` reports providerConfigured=true and FFmpeg available.
2. Confirm `/api/live/catalog?page=1&limit=100` returns channels and categories.
3. Test one known-good MPEG-TS channel on Android/desktop.
4. Test HLS AAC remux on iPhone Safari.
5. Test the chat with two browser sessions.
6. Test P2P only after HLS works over HTTP, using at least two viewers on the same channel.
7. Test a deliberate Worker relay failure and confirm direct Tuliprox fallback.
8. Test a backup origin only if a real backup is configured.

This is a public test prototype, not a claim of global-scale capacity. Public rebroadcast requires the relevant rights and provider permission.
