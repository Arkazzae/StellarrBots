// A web server on 127.0.0.1 for the links in the tests, and a way to fetch from it.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";

const types = { ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".oga": "audio/ogg", ".flac": "audio/flac", ".wav": "audio/wav", ".m4a": "audio/mp4", ".mp4": "audio/mp4", ".webm": "audio/webm", ".ts": "video/mp2t" };

/** Pages by path: a function `(request, response)`, a path to a file, or `{ type, text }`. */
export async function web(t, pages = {}) {
  const requests = [];
  const server = createServer(async (request, response) => {
    requests.push({ path: request.url, headers: request.headers });
    const page = pages[request.url];
    if (typeof page === "function") return page(request, response);
    if (page === undefined) return response.writeHead(404).end();
    if (typeof page === "object") return response.writeHead(200, { "Content-Type": page.type }).end(page.text);
    const bytes = await readFile(page);
    response.writeHead(200, { "Content-Type": types[extname(page)] ?? "application/octet-stream", "Content-Length": bytes.length }).end(bytes);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const host = `127.0.0.1:${server.address().port}`;
  return { host, url: `http://${host}`, pages, requests };
}
