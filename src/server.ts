import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { ZodError } from 'zod';
import { command, commands, parseJson } from './commands.js';
import { scenarios } from './scenarios.js';

const MAX = 64 * 1024;
export function api() {
  let workers = 0;
  return createServer({ requestTimeout: 10000, headersTimeout: 5000 }, async (req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(body));
    };
    const host = req.headers.host ?? '';
    if (
      !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ||
      (req.headers.origin && req.headers.origin !== `http://${host}`)
    )
      return reply(403, { error: 'Local clients only' });
    if (req.method === 'GET' && req.url === '/health')
      return reply(200, { service: 'uvori', scenarios, broadcast: false });
    const name = commands.find((c) => req.url === `/v1/${c}`);
    if (!name || req.method !== 'POST') return reply(404, { error: 'Unknown route' });
    if (req.headers['content-type']?.split(';')[0] !== 'application/json')
      return reply(415, { error: 'Expected application/json' });
    let running = false;
    try {
      const parts: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX) return reply(413, { error: 'Body too large' });
        parts.push(chunk);
      }
      const data = parseJson(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)));
      if (name === 'run') {
        if (workers >= 2) return reply(503, { error: 'Sandbox busy' });
        workers++;
        running = true;
      }
      reply(200, await command(name, data));
    } catch (e) {
      if (e instanceof ZodError)
        return reply(422, { error: 'Invalid request', issues: e.issues.slice(0, 8) });
      if (e instanceof SyntaxError || e instanceof TypeError) return reply(400, { error: 'Malformed input' });
      if (e instanceof Error && ('cmd' in e || 'syscall' in e))
        return reply(503, { error: 'Sandbox unavailable; check .venv and pinned fixtures' });
      reply(422, { error: e instanceof Error ? e.message.slice(0, 300) : 'Request rejected' });
    } finally {
      if (running) workers--;
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 8787);
  api().listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}`));
}
