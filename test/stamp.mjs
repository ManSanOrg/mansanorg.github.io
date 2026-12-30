// After every change to the app:  npm run stamp
// The page asks for each file by a name with its version in it, so after an update a browser never mixes old and new files.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const place = file => new URL(`../${file}`, import.meta.url), read = file => readFileSync(place(file), 'utf8');
const version = text => createHash('sha1').update(text.replaceAll('\r', '')).digest('hex').slice(0, 8);

export function stamped() {
  const app = read('app.js').replace(/'\.\/(\w+\.js)(?:\?v=\w+)?'/g, (_, file) => `'./${file}?v=${version(read(file))}'`);
  const page = read('index.html').replace(/(src|href)="([\w./]+\.(?:js|css))(?:\?v=\w+)?"/g, (_, kind, file) => `${kind}="${file}?v=${version(file === 'app.js' ? app : read(file))}"`);
  return { 'app.js': app, 'index.html': page };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) for (const [file, text] of Object.entries(stamped())) writeFileSync(place(file), text);
