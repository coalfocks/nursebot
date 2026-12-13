// ISOLATED p87vit PREVIEW front server (localhost only, behind a Tailscale Funnel path).
// - /api/*  -> the isolated monitoring gateway (auth, rest passthrough, monitoring API), same origin: no CORS, no mixed content
// - else    -> the static build with SPA fallback to index.html
// Accepts paths with or without the /p87vit mount prefix.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const PORT = Number(process.env.PORT ?? 55724), GATEWAY = process.env.GATEWAY ?? 'http://127.0.0.1:55723', DIST = path.resolve(process.env.DIST);
const MOUNT = process.env.MOUNT ?? '/p87vit';
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const sec = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow', 'x-frame-options': 'DENY' };
http.createServer(async (req, res) => {
  try {
    let p = new URL(req.url, 'http://x').pathname; const search = new URL(req.url, 'http://x').search;
    if (p === MOUNT) p = '/'; else if (p.startsWith(MOUNT + '/')) p = p.slice(MOUNT.length);
    if (p.startsWith('/api/')) {
      const chunks = []; for await (const c of req) chunks.push(c);
      const headers = { ...req.headers }; delete headers.host; delete headers.connection; delete headers['content-length'];
      const up = await fetch(GATEWAY + p.slice(4) + search, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks), redirect: 'manual' });
      const h = { ...sec }; up.headers.forEach((v, k) => { if (!['content-encoding', 'transfer-encoding', 'connection', 'content-length'].includes(k)) h[k] = v; });
      res.writeHead(up.status, h); return res.end(Buffer.from(await up.arrayBuffer()));
    }
    let file = path.join(DIST, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
    if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
    const isIndex = file.endsWith('index.html');
    res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream', 'cache-control': isIndex ? 'no-store' : 'public, max-age=300', ...sec });
    fs.createReadStream(file).pipe(res);
  } catch (e) { console.error('front error', e?.message); res.writeHead(502, sec); res.end('bad gateway'); }
}).listen(PORT, '127.0.0.1', () => console.log(`p87vit front on ${PORT}, dist ${DIST}`));
