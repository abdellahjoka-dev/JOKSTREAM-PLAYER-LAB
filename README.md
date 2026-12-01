# JOKSTREAM Player Lab

An isolated browser-based laboratory for testing the JOKSTREAM live player without changing the production website or its Cloudflare workers.

## Stage 1 — baseline

- Uses the current deployed JOKSTREAM `LivePlayer.jsx` implementation as the baseline.
- Reads the first 100 live channel records from the existing read-only catalogue endpoint.
- Plays through the existing audio relay route.
- Includes a small diagnostics panel and a staged feature roadmap.

## Planned stages

1. Baseline playback and mobile compatibility.
2. IndexedDB segment cache with storage quotas, expiry and integrity checks.
3. Request coalescing and safe prefetch.
4. Adaptive buffering, network-aware recovery and metrics.
5. Optional browser-to-browser cached segment delivery.
6. WebRTC signaling, peer scoring, upload limits and automatic source fallback.

## Safety boundaries

- No changes to the production JOKSTREAM repository.
- No changes to `jokstream-api`, `jokflix` or Tuliprox.
- The original stream remains the fallback; peer delivery is optional.
- No provider credentials or private keys are placed in browser code.

## Run

```bash
npm install
npm run dev
```
