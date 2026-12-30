// A small stand-in for GitHub that lives in memory, for the tests and for trying the app on this PC.
// It serves the app with GitHub's address swapped for its own. By hand:  npm run pretend -- ../library
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const APP = fileURLToPath(new URL('..', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
export const shaOf = data => createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex');

// libraries: { 'owner/name': { private: true, files: { 'notes/a.md': Buffer } } }, keys: { key: { write: true } }
export async function pretendGitHub({ libraries, keys, port = 0 }) {
  const state = { libraries, keys, busyNextSave: false, late: null, looks: 0, loads: 0 }, versions = new Map(); // every version that was ever sent or saved
  const server = createServer(async (req, res) => {
    const send = (status, body, type = 'application/json') => res.writeHead(status, { 'content-type': type }).end(type === 'application/json' ? JSON.stringify(body) : body);
    const url = new URL(req.url, 'http://x');
    const api = /^\/repos\/([^/]+\/[^/]+)\/(?:contents|git\/(blobs))\/(.+)$/.exec(url.pathname);
    if (!api && url.pathname !== '/graphql') {
      const path = normalize(join(APP, url.pathname === '/' ? 'index.html' : url.pathname));
      try {
        let data = readFileSync(path.startsWith(APP) ? path : '');
        if (/\.(html|js)$/.test(path) && !path.includes('vendor')) data = data.toString().replaceAll('https://api.github.com', `http://${req.headers.host}`);
        return send(200, data, TYPES[extname(path)] ?? 'application/octet-stream');
      } catch { return send(404, 'not found', 'text/plain'); }
    }

    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
    const key = state.keys[req.headers.authorization?.replace('Bearer ', '')];
    if (!key) return send(401, { message: 'Bad credentials' });

    if (!api) {
      const name = `${body.variables.owner}/${body.variables.name}`;
      const library = state.libraries[name];
      if (!library) return send(200, { data: { repository: null }, errors: [{ type: 'NOT_FOUND', message: `Could not resolve to a Repository with the name '${name}'.` }] });
      const { files, time } = state.late ?? { files: library.files, time: new Date() }; // `late` is an answer from a copy that is behind
      const entries = Object.entries(files).filter(([path]) => path.startsWith('notes/')).map(([path, data]) => {
        const [name, inFolder] = path.slice(6).split('/');
        if (inFolder) return { name, object: {} }; // a folder is not a Blob
        versions.set(shaOf(data), data);
        return { name, object: { oid: shaOf(data), text: data.includes(0) ? null : data.subarray(0, 512 * 1024).toString(), isTruncated: data.length > 512 * 1024 } };
      });
      const oid = shaOf(Buffer.from(JSON.stringify(entries.map(e => [e.name, e.object.oid])))), all = body.query.includes('entries');
      state[all ? 'loads' : 'looks']++;
      return send(200, { data: { repository: { isPrivate: library.private, object: entries.length ? { oid, ...(all ? { entries } : {}) } : null, head: { committedDate: time.toISOString() } } } });
    }

    const files = state.libraries[api[1]]?.files, path = decodeURIComponent(api[3]);
    if (!files || (api[2] && !versions.has(path))) return send(404, { message: 'Not Found' });
    if (api[2]) return send(200, { sha: path, encoding: 'base64', content: versions.get(path).toString('base64') });
    if (req.method === 'GET') {
      if (!files[path]) return send(404, { message: 'Not Found' });
      if (req.headers.accept?.includes('raw')) return send(200, files[path], 'application/vnd.github.raw+json');
      if (files[path].length > 1024 * 1024) return send(200, { sha: shaOf(files[path]), encoding: 'none', content: '' });
      return send(200, { sha: shaOf(files[path]), encoding: 'base64', content: files[path].toString('base64').replace(/.{60}/g, '$&\n') });
    }
    if (!key.write) return send(403, { message: 'Resource not accessible by personal access token' });
    if (state.busyNextSave) { state.busyNextSave = false; return send(409, { message: 'is at abc but expected def' }); }
    const now = files[path] && shaOf(files[path]), commit = { committer: { date: new Date().toISOString() } };
    if (req.method === 'DELETE') {
      if (!now) return send(404, { message: 'Not Found' });
      if (body.sha !== now) return send(409, { message: `${path} does not match ${body.sha}` });
      delete files[path];
      return send(200, { content: null, commit });
    }
    if (now && !body.sha) return send(422, { message: 'Invalid request.\n\n"sha" wasn\'t supplied.' });
    if (body.sha && body.sha !== now) return send(409, { message: `${path} does not match ${body.sha}` });
    files[path] = Buffer.from(body.content, 'base64');
    versions.set(shaOf(files[path]), files[path]);
    send(now ? 200 : 201, { content: { sha: shaOf(files[path]) }, commit });
  });
  await new Promise(done => server.listen(port, '127.0.0.1', done));
  return Object.assign(state, { url: `http://127.0.0.1:${server.address().port}/`, close: () => { server.close(); server.closeAllConnections(); } });
}

export function readLibrary(folder) {
  const files = {};
  for (const sub of ['notes', 'files']) for (const name of readdirSync(join(folder, sub))) files[`${sub}/${name}`] = readFileSync(join(folder, sub, name));
  return { private: true, files };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { url } = await pretendGitHub({ port: 8123, libraries: { 'me/notes': readLibrary(process.argv[2]) }, keys: { pretend: { write: true } } });
  console.log(`Open ${url}  repository: me/notes  key: pretend   (edits are forgotten when this stops)`);
}
