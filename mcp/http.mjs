import { createServer as http } from 'node:http';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { connection } from './server.mjs';
import { endpoint } from './endpoint.mjs';
import { hostedCredentials } from './hosted-profile.mjs';
import { localInstagram } from './local-instagram.mjs';

export function gateway(env = process.env, call, keySet) {
  let campaigns;
  if (env.MAGICWORD_INSTAGRAM_RUNNER === '1') {
    const selected = hostedCredentials(env.MAGICWORD_HOSTED_PROFILE);
    if (!selected) throw Error('The opt-in Instagram gateway needs a private hosted profile.');
    if (env.MAGICWORD_URL && new URL(env.MAGICWORD_URL).href !== selected.url + '/')
      throw Error('MAGICWORD_URL must match the selected Instagram profile’s console origin.');
    campaigns = localInstagram('http', selected, env);
    if (!campaigns.configured) throw Error('Connect the Instagram account in the selected hosted profile.');
    call ??= connection({ MAGICWORD_URL: selected.url, MAGICWORD_ADMIN_PASSWORD: selected.password });
  }
  const handle = endpoint(env, call ?? connection(env), keySet, campaigns);
  return http(async (req, res) => {
    try {
      const disconnected = new AbortController();
      res.once('close', () => {
        if (!res.writableEnded) disconnected.abort();
      });
      const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Readable.toWeb(req);
      const request = new Request('http://127.0.0.1' + req.url, {
        method: req.method,
        headers: req.headers,
        body,
        duplex: 'half',
        signal: disconnected.signal,
      });
      const result = await handle(request);
      res.writeHead(result.status, Object.fromEntries(result.headers));
      res.end(Buffer.from(await result.arrayBuffer()));
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  gateway().listen(
    Number(process.env.MAGICWORD_MCP_PORT || 8792),
    process.env.MAGICWORD_MCP_BIND || '127.0.0.1',
    () => console.log('Remote MCP gateway listening.'),
  );
}
