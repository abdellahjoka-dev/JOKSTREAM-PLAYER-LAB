import http from 'node:http';
import { spawn } from 'node:child_process';
import { URL } from 'node:url';

const PORT = Number(process.env.PORT || 10000);
const ALLOWED_ORIGIN = 'https://jokstream-player-lab.onrender.com';
const TULIPROX_HOST = 'iptv-tuliprox-test-84lb-84lb.onrender.com';

const server = http.createServer((req, res) => {
  const origin = req.headers.origin || '';
  if (origin === ALLOWED_ORIGIN) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
  }
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const parsed = new URL(req.url, 'http://localhost');
  if (parsed.pathname === '/health') {
    res.writeHead(200, {'content-type':'application/json','cache-control':'no-store'});
    return res.end(JSON.stringify({ok:true,service:'isolated-aac-transcoder',ffmpeg:'available'}));
  }
  if (parsed.pathname !== '/aac' || req.method !== 'GET') {
    res.writeHead(404, {'content-type':'text/plain'}); return res.end('Not found');
  }
  if (origin !== ALLOWED_ORIGIN) {
    res.writeHead(403, {'content-type':'text/plain'}); return res.end('Origin not allowed');
  }
  const raw = parsed.searchParams.get('url');
  let upstream;
  try { upstream = new URL(raw); } catch { res.writeHead(400); return res.end('Invalid stream URL'); }
  if (upstream.protocol !== 'https:' || upstream.hostname !== TULIPROX_HOST || !upstream.pathname.startsWith('/m3u-stream/')) {
    res.writeHead(400); return res.end('Only the configured Tuliprox M3U stream path is allowed');
  }
  const args = [
    '-hide_banner','-loglevel','warning','-nostdin',
    '-rw_timeout','15000000','-i',upstream.toString(),
    '-map','0:v:0?','-map','0:a:0?',
    '-c:v','copy','-c:a','aac','-b:a','128k','-ac','2','-ar','48000',
    '-mpegts_flags','+resend_headers','-f','mpegts','pipe:1'
  ];
  const ff = spawn('ffmpeg', args, { stdio:['ignore','pipe','pipe'] });
  let sentHeaders = false;
  let stderr = '';
  let finished = false;
  const fail = (status, message) => {
    if (finished) return;
    finished = true;
    if (!sentHeaders && !res.headersSent) { res.writeHead(status, {'content-type':'text/plain','cache-control':'no-store'}); res.end(message); }
    else res.destroy(new Error(message));
  };
  ff.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-2500); });
  ff.stdout.on('data', chunk => {
    if (!sentHeaders) {
      sentHeaders = true;
      res.writeHead(200, {'content-type':'video/mp2t','cache-control':'no-store','x-content-type-options':'nosniff'});
    }
    res.write(chunk);
  });
  ff.on('error', err => fail(502, 'FFmpeg start failed: '+err.message));
  ff.on('close', code => {
    if (finished) return;
    finished = true;
    if (!sentHeaders) {
      res.writeHead(502, {'content-type':'text/plain','cache-control':'no-store'});
      res.end('AAC conversion produced no MPEG-TS data. '+(stderr.trim().slice(-900) || 'FFmpeg exit '+code));
    } else res.end();
  });
  res.on('close', () => { if (!res.writableEnded && !finished) { finished=true; ff.kill('SIGTERM'); } });
});

server.listen(PORT, '0.0.0.0', () => console.log('AAC lab service listening on '+PORT));
