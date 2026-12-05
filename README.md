# JOKSTREAM LIVE

Public live-streaming site built on the verified JOKSTREAM Player Lab playback baseline.

## Runtime flow

- The browser requests the live catalogue from this Node service.
- This service fetches the Xtream-compatible catalogue directly from Tuliprox and keeps a short in-memory cache; it does not wait for D1 catalogue synchronization.
- MPEG-TS playback is proxied through the Cloudflare Worker by default. If that path fails, the server falls back to Tuliprox directly.
- The AAC MPEG-TS route uses the system FFmpeg binary: video copy + AAC-LC audio, preserving the previously verified conversion path.
- The iPhone / compatibility route creates a rolling HLS playlist and short-lived TS segments with FFmpeg. Segment files live only in the temporary runtime directory and are deleted after the channel becomes idle.
- Provider credentials stay in server environment variables. The browser receives short-lived signed stream tickets, never the Tuliprox username or password.

## Playback modes

| Mode | Purpose |
| --- | --- |
| MPEG-TS | Primary low-overhead playback path |
| HLS source | Plays an HLS source when Tuliprox supplies one |
| AAC MPEG-TS | Verified video-copy + AAC audio conversion |
| HLS + AAC | FFmpeg compatibility output for Safari / iPhone and optional P2P |

The HLS converter copies video by default to limit CPU usage and transcodes audio to AAC-LC. If a source video codec is not supported by a target device, set `HLS_VIDEO_CODEC=libx264`; this improves compatibility but uses significantly more CPU and must be load-tested before public scale.

## P2P and WebSockets

- HLS P2P uses the Apache-2.0 `p2p-media-loader-hlsjs` integration and WebRTC DataChannels.
- The WebTorrent trackers are reached over WSS for peer discovery and WebRTC signaling.
- The initial mesh is deliberately bounded to 4 peers and 2 concurrent P2P segment downloads per stream.
- P2P is opt-in because WebRTC peers may learn each other's public network IP addresses.
- A weak connection is receive-only; users can also disable P2P or upload sharing.
- P2P is optional. If no peers connect or a tracker is unavailable, HLS falls back to HTTP.
- The app's own `/ws` endpoint broadcasts per-process channel viewer presence. It is not a global count across multiple Render instances.

P2P applies to HLS segments, not the continuous MPEG-TS route. It does not create bandwidth: it redistributes available viewer upload capacity. Public tracker availability and NAT traversal vary by network; some clients may need a relay, which can add cost.

## Failover and DNS

- Cloudflare Worker is the preferred stream relay, with direct Tuliprox fallback.
- `TULIPROX_BACKUP_BASE_URL` accepts comma-separated backup Tuliprox origins. The server tries a backup after a network failure or upstream 5xx.
- Render and Cloudflare already provide stable hostnames. Dynamic DNS is not required unless a future origin uses a changing public IP.
- Fast-Flux IP rotation is intentionally not used. Health-based origin fallback and stable DNS are the safer availability design.

## Environment variables

| Variable | Required | Default / purpose |
| --- | --- | --- |
| `TULIPROX_BASE_URL` | No | Current Tuliprox Render URL |
| `JOKSTREAM_LAB_USERNAME` / `JOKSTREAM_LAB_PASSWORD` | Yes | Existing Tuliprox output account credentials |
| `TULIPROX_USERNAME` / `TULIPROX_PASSWORD` | Alternative | Aliases for the same output credentials |
| `JOKSTREAM_EDGE_ENGINE_URL` | No | Cloudflare Worker URL |
| `JOKSTREAM_STREAM_SOURCE` | No | Defaults to Worker with direct fallback; set `direct` to bypass Worker |
| `TULIPROX_BACKUP_BASE_URL` | No | Optional comma-separated backup origins |
| `STREAM_SIGNING_SECRET` | Recommended | Stable random secret for signed URLs; set the same value on all instances before scaling |
| `FFMPEG_PATH` | No | Defaults to `/usr/bin/ffmpeg` |
| `MAX_HLS_SESSIONS` | No | Defaults to 2 distinct live channels per instance; same-channel viewers share one transcode |
| `HLS_SEGMENT_SECONDS` | No | Defaults to 4 seconds |
| `HLS_VIDEO_CODEC` | No | Defaults to `copy`; optionally `libx264` for broader video compatibility |
| `JOKSTREAM_ENABLE_D1_CATALOG` | No | Must be explicitly `true` together with `JOKSTREAM_CATALOG_SOURCE=edge` to opt back into D1 |

Do not put provider credentials in GitHub, frontend code, URLs shown to the browser, or diagnostic reports.

## Render

- Runtime: Node.js 22+
- Build: `npm install --no-audit --no-fund && npm run build`
- Start: `npm start`
- Health check: `/healthcheck`
- FFmpeg must be available as a system binary. Do not use `ffmpeg-static`; it previously caused a native crash in this environment.

## Important capacity notes

The current free-instance safety limits are intentionally conservative:
- One AAC MPEG-TS transcode at a time.
- Two distinct HLS transcode sessions by default; viewers on the same channel share a session.
- HLS segments are temporary rolling files, not a persistent video archive.
- Viewer presence is per running process.
- These limits must be measured under real concurrent users before increasing them or advertising a capacity figure.

## Local development

```bash
npm install
npm run build
npm start
```

The P2P library is `p2p-media-loader` by Novage, licensed under Apache-2.0. See https://github.com/Novage/p2p-media-loader.
