// localhost only, nothing else on the network can reach it
import http from 'node:http';

export const PORT = 7337;

export function serve(handle, port = PORT) {
  let allowed;
  const server = http.createServer(async (req, res) => {
    const deny = (code) => { res.writeHead(code).end(); };
    // stops dns rebinding
    if (!allowed.has(req.headers.host)) return deny(421);
    if (req.headers.origin && !allowed.has(req.headers.origin.replace(/^http:\/\//, ''))) return deny(403);
    try {
      const chunks = [];
      let size = 0;
      for await (const c of req) {
        size += c.length;
        if (size > 40 * 1024 * 1024) return deny(413);
        chunks.push(c);
      }
      const hasBody = !['GET', 'HEAD'].includes(req.method);
      const out = await handle(new Request(`http://${req.headers.host}${req.url}`, {
        method: req.method, headers: req.headers, body: hasBody ? Buffer.concat(chunks) : undefined,
      }));
      res.writeHead(out.status, Object.fromEntries(out.headers));
      res.end(Buffer.from(await out.arrayBuffer()));
    } catch { if (!res.headersSent) deny(400); }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const p = server.address().port;
      allowed = new Set([`127.0.0.1:${p}`, `localhost:${p}`]);
      resolve({ url: `http://localhost:${p}`, close: () => new Promise((r) => { server.close(r); server.closeAllConnections(); }) });
    });
  });
}
