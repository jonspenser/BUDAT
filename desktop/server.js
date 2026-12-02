// Tiny local server: serves the web build and proxies NOAA (same as the Vercel rewrites).
const http = require('http'), fs = require('fs'), path = require('path');
const PROXY = { '/proxy/ndbc/': 'https://www.ndbc.noaa.gov/', '/proxy/coops/': 'https://api.tidesandcurrents.noaa.gov/' };
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.css': 'text/css', '.svg': 'image/svg+xml' };
function start(root, port = 0) {
  const server = http.createServer(async (req, res) => {
    const u = req.url.split('?')[0], qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    for (const [p, target] of Object.entries(PROXY)) {
      if (u.startsWith(p)) {
        try {
          const r = await fetch(target + u.slice(p.length) + qs, { headers: req.headers.range ? { Range: req.headers.range } : {} });
          const buf = Buffer.from(await r.arrayBuffer());
          res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'text/plain', 'Cache-Control': 'no-store' });
          return res.end(buf);
        } catch (e) { res.writeHead(502); return res.end('proxy error'); }
      }
    }
    let f = path.join(root, decodeURIComponent(u));
    if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(root, 'index.html');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise(ok => server.listen(port, '127.0.0.1', () => ok(server)));
}
module.exports = { start };
if (require.main === module) start(path.resolve(process.argv[2]), +process.argv[3] || 8099).then(s => console.log('http://127.0.0.1:' + s.address().port));
