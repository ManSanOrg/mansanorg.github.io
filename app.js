import { openLibrary, versionOf } from './store.js?v=ae0a2312';
import { SMALL, belowHeight, dot, drawWeb, fitsIn, roomFor } from './web.js?v=c2b015a7';
const { marked, DOMPurify, katex } = globalThis;

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};
const PICTURES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif' };
const TEMPLATE = '\n\n## When to use it\n\n\n\n## What goes wrong\n\n\n\n## Example\n\n```python\n\n```\n\n## Recall questions\n\n1. \n2. \n';

let library = null, repo = '', notes = new Map(), fetched = new Map(), loadError = '', isPublic, saves = 0, state = '';

// ---- Note files: a few "name: value" lines between --- marks, then the text ----

const FIELDS = ['title', 'subject', 'topic'];
const MARKS = { 'know it': 'Know it', rusty: 'Rusty', forgot: 'Forgot', '': 'Not marked' };

// The app writes old-names: ["One","Two"]. Typed by hand it may also be One, Two or a line for each.
function splitHead(head) {
  const names = [], others = [];
  let mine = false;
  for (const line of head) {
    const first = line.startsWith('old-names:');
    mine = first || (mine && /^\s*- |^\s+\S/.test(line));
    if (!mine) { others.push(line); continue; }
    const value = line.replace(/^old-names:|^\s*- /, '').trim();
    const found = first ? value.replace(/^\[|\]$/g, '').match(/"(?:[^"\\]|\\.)*"(?=\s*(?:,|$))|'[^']*'(?=\s*(?:,|$))|[^,\s][^,]*/g) ?? [] : [value];
    names.push(...found.map(name => { // quotes around a name are not part of it, and 3.10 stays 3.10
      try { const text = JSON.parse(name); if (typeof text === 'string') return text; } catch { /* typed by hand */ }
      return name.replace(/^(["'])(.*)\1$/, '$2');
    }));
  }
  return { others, names: names.map(n => n.trim()).filter(Boolean) };
}

function parse({ slug, text, sha, cut }) {
  text = text.replace(/^\uFEFF/, ''); // Windows programs may add this invisible mark
  const found = /^---\r?\n(?=[\w-]+:)([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  const head = found ? found[1].split(/\r?\n/) : [];
  const get = name => {
    const value = head.find(line => line.startsWith(name + ':'))?.slice(name.length + 1).trim() ?? '';
    try { return value.startsWith('"') ? String(JSON.parse(value)) : value; } catch { return value; }
  };
  return {
    slug, sha, cut, head, old: splitHead(head).names, body: text.slice(found?.[0].length ?? 0).replace(/^(?:[ \t]*\r?\n)+|\s+$/g, ''),
    title: get('title') || slug, subject: get('subject'), topic: get('topic'), mark: Object.keys(MARKS).find(m => m === get('mark').toLowerCase()) ?? '',
  };
}

function build(note) {
  const quote = v => (/[:#"'[\]{}\r\n]|^[-?!&*|>%@`]/.test(v) ? JSON.stringify(v) : v);
  const others = splitHead(note.head).others.filter(line => !FIELDS.some(name => line.startsWith(name + ':')));
  const known = new Set([sameName(note.title)]); // links to the names it had before must keep working
  const old = [...note.old, note.was ?? ''].filter(n => n.trim() && !known.has(sameName(n)) && known.add(sameName(n)));
  return ['---', ...FIELDS.map(name => `${name}: ${quote(note[name].trim())}`), ...others, ...(old.length ? [`old-names: ${JSON.stringify(old)}`] : []), '---', '', note.body.replace(/^(?:[ \t]*\n)+|\s+$/g, ''), ''].join('\n');
}

// The same note with another mark. Everything else in its file stays.
function withMark(note, mark) {
  const isMark = line => line.startsWith('mark:'), at = note.head.findIndex(isMark), head = note.head.filter((line, i) => !isMark(line) || i === at);
  head.splice(at < 0 ? head.length : at, at < 0 ? 0 : 1, ...(mark ? [`mark: ${mark}`] : []));
  return build({ ...note, head });
}

// ---- Links: [[Note name]] ----

const sameName = name => name.normalize().toLowerCase().replace(/\s+/g, ' ').trim();

// A note that has the name now goes before notes that had it earlier.
function notesNamed(name, some = notes) {
  const all = [...some.values()], wanted = sameName(name), now = all.filter(n => sameName(n.title) === wanted);
  return now.length ? now : all.filter(n => n.old.some(old => sameName(old) === wanted));
}

const noteLink = note => `#note/${encodeURIComponent(note.slug)}`;

const linksIn = new WeakMap(); // read once for each version of a note
function linked() { // each two notes that are linked, once. A link that leads to no note, or to more than one, is left out.
  const pairs = new Map();
  for (const note of notes.values()) {
    if (!linksIn.has(note)) {
      const names = [];
      try { marked.walkTokens(marked.lexer(note.body), token => { if (token.type === 'noteLink') names.push(token.to); }); } catch { /* shown as plain text, so without links */ }
      linksIn.set(note, names);
    }
    for (const name of linksIn.get(note)) { // shortcut: compares each link with every note, make an index when step 7 brings 1,000 notes
      const found = notesNamed(name);
      if (found.length === 1 && found[0] !== note) pairs.set([note.slug, found[0].slug].sort().join('/'), [note, found[0]]);
    }
  }
  return [...pairs.values()];
}

let presses = 0;
function linkTo(name) {
  const found = notesNamed(name);
  if (found.length) return el('a', { textContent: name, href: found.length > 1 ? `#which/${encodeURIComponent(name)}` : noteLink(found[0]) });
  return el('a', { textContent: name, className: 'missing', title: 'Not written yet. Press to start this note.', href: `#new/${encodeURIComponent(name)}`, onclick: async event => {
    event.preventDefault();
    const link = event.currentTarget, here = location.href, press = ++presses;
    if (link.nextElementSibling?.role !== 'status') link.after(el('small', { role: 'status', className: 'quiet', textContent: ' Checking…' }));
    await refresh(); // the other device may have made it meanwhile
    if (link.nextElementSibling?.role === 'status') link.nextElementSibling.remove();
    if (press === presses && location.href === here) location.href = notesNamed(name).length ? linkTo(name).href : link.href;
  } });
}

function showWhich(name) {
  $('main').replaceChildren(backLink(), el('h1', { textContent: name }),
    el('p', { textContent: 'More than one note has this name. Which one do you mean?' }),
    el('ul', { className: 'choices' }, ...notesNamed(name).map(n => el('li', {}, el('a', { href: noteLink(n), textContent: `${n.title} (${[n.subject, n.topic].filter(Boolean).join(', ') || 'no subject'})` })))));
}

// ---- Drafts: kept on this device until GitHub confirms the save ----

const draftKey = slug => `draft:${repo}:${slug}`;
const unkept = new Map(); // drafts the device had no room for: they last until this page closes
const stored = key => unkept.get(key) ?? localStorage.getItem(key);
const draftSlugs = () => [...new Set([...Object.keys(localStorage), ...unkept.keys()])]
  .filter(k => k.startsWith(draftKey(''))).map(k => k.slice(draftKey('').length));
const readDraft = slug => JSON.parse(stored(draftKey(slug)));
function dropDraft(key) { unkept.delete(key); localStorage.removeItem(key); }
function keepDraft(key, draft) {
  const text = JSON.stringify(draft);
  try { localStorage.setItem(key, text); unkept.delete(key); return true; } catch { unkept.set(key, text); return false; }
}
window.addEventListener('beforeunload', event => { if (unkept.size || saving.size) event.preventDefault(); });

// ---- Signing in ----

function showSignIn(message = '') {
  leaveEditor();
  library = null; state = '';
  notes.clear(); fetched.clear();
  $('main').replaceChildren(); $('list').replaceChildren(); $('search').value = '';
  $('app').hidden = true; $('signin').hidden = false;
  const kept = draftSlugs().length;
  $('signin-message').textContent = [message, kept && `Unsaved edits kept on this device: ${kept}. Sign in to get back to them.`].filter(Boolean).join(' ');
  $('repo').value = repo; $('key').value = '';
}

function signOut(message) {
  localStorage.removeItem('library');
  showSignIn(message);
}

window.addEventListener('storage', event => { // another tab changed something; `key` is null when all of it was cleared
  if ((event.key ?? 'library') === 'library' && !event.newValue && !$('app').hidden) showSignIn('You signed out in another tab.');
});

function showApp() {
  $('signin').hidden = true; $('app').hidden = false;
  $('library').textContent = repo;
  drawList(); show();
}

$('signin').addEventListener('submit', async event => {
  event.preventDefault();
  const name = /^(?:https?:\/\/)?(?:github\.com\/)?([\w-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec($('repo').value.trim())?.[1].toLowerCase();
  const key = $('key').value.trim();
  const say = text => { $('signin-message').textContent = text; };
  if (!name) return say('Write the repository as owner/repository.');
  if (!/^\w+$/.test(key)) return say('This does not look like a GitHub key. Copy it again without spaces.');
  say('Opening…');
  const opening = library = openLibrary(name, key);
  let loaded;
  try { loaded = await opening.load(); } catch (e) { if (library === opening) say(e.message); return; }
  if (library !== opening) return;
  repo = name;
  take(loaded);
  try { localStorage.setItem('library', JSON.stringify({ repo, key })); } catch { /* works until the page closes */ }
  navigator.storage?.persist?.(); // ask the browser not to clear the key and drafts
  showApp();
});

$('signout').addEventListener('click', () => signOut());

// ---- Loading ----

function take(loaded) {
  notes = new Map(loaded.notes.map(n => [n.slug, notes.get(n.slug)?.sha === n.sha ? notes.get(n.slug) : parse(n)]));
  isPublic = !loaded.isPrivate; state = loaded.state;
  loadError = '';
}

function countSave() { saves++; state = ''; } // the other device may put back exactly what was there before this save, and that is news too

// One question at a time, so an older answer never replaces a newer one. It is asked again when something happened meanwhile.
// `quiet` is for looking by itself: then one failure alone is not worth a message.
let asking = null, missed = 0;
function refresh({ quiet = false } = {}) {
  if (asking?.from === library) { if (!quiet) { asking.again = true; asking.quiet = false; } } else {
    const mine = asking = { from: library, quiet };
    mine.done = ask(mine).finally(() => { if (asking === mine) asking = null; planLook(); });
  }
  return asking.done;
}

async function ask(mine) {
  do {
    mine.again = false;
    const before = saves, old = notes, message = `${loadError}${isPublic}`;
    try {
      const loaded = await mine.from.load(state);
      if (mine.from !== library) return;
      if (before !== saves) { mine.again = true; continue; } // a save finished meanwhile, so this answer is old
      if (loaded) take(loaded);
      loadError = ''; missed = 0;
    } catch (e) {
      if (mine.from !== library) return;
      if (e.status === 401 && !mine.refused) { // signing out forgets the key, so one odd answer is not enough
        mine.refused = mine.again = true;
        await new Promise(done => { setTimeout(done, 2000); });
        if (mine.from !== library) return;
        continue;
      }
      missed++;
      if (e.status === 401 && !$('editor')) return signOut(e.message);
      if (mine.quiet && missed < 2) continue;
      loadError = e.message;
    }
    showNews(old, message !== `${loadError}${isPublic}`);
  } while (mine.again);
}

// Draws only what changed, so that nothing moves, and nothing selected or focused gets lost, while you read.
const linksOf = (note, some) => JSON.stringify((linksIn.get(note) ?? []).map(name => notesNamed(name, some).map(n => n.slug))); // where the links in its text lead
function showNews(old, newMessage) {
  const changed = old.size !== notes.size || [...notes].some(([slug, note]) => old.get(slug) !== note);
  if (!changed && !newMessage) return;
  drawList();
  if ($('editor') || $('waiting')) return;
  const [page, slug] = route(), note = notes.get(slug), was = old.get(slug);
  if (page !== 'note' || !note || !was || withMark(note, '') !== withMark(was, '') || linksOf(was, old) !== linksOf(was, notes)) return show();
  swap('aside', webOf(note));
  if (note !== was) swap('.marks', markButtons(note));
}

function swap(part, fresh) {
  const old = $('main').querySelector(part), at = focusIn(old);
  old?.replaceWith(fresh);
  focusAgain(fresh, at);
}

// What is drawn again gets the keyboard back on the same link or button.
const targetOf = node => node.getAttribute('href') ?? node.textContent;
const focusIn = part => (part?.contains(document.activeElement) ? targetOf(document.activeElement) : null);
const focusAgain = (part, at) => at !== null && [...part.querySelectorAll('a, button')].find(node => targetOf(node) === at)?.focus({ preventScroll: true });

// While the app is on the screen it looks for news from the other device: every 15 seconds, and less often while GitHub can't be reached.
let nextLook;
function look() {
  if (!document.hidden && !$('app').hidden && !saving.size) refresh({ quiet: true }); else planLook();
}
function planLook() { // after every answer, so questions never pile up
  clearTimeout(nextLook);
  nextLook = setTimeout(look, 15000 * 2 ** Math.min(missed, 4));
}
window.addEventListener('focus', look);
window.addEventListener('online', look);
document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('app').hidden) refresh(); });

// ---- List and search ----

function drawList() {
  const words = $('search').value.toLowerCase().split(/\s+/).filter(Boolean);
  const drafts = new Set(draftSlugs());
  const lost = [...drafts].filter(slug => !notes.has(slug)).map(slug => ({ ...readDraft(slug), slug, unsaved: true }));
  const found = [...lost, ...notes.values()]
    .filter(n => words.every(w => `${n.title} ${n.subject} ${n.topic} ${n.body}`.toLowerCase().includes(w)))
    .sort((a, b) => a.subject.localeCompare(b.subject) || a.topic.localeCompare(b.topic) || a.title.localeCompare(b.title));

  const list = [];
  let subject, topic;
  for (const n of found) {
    if (n.subject !== subject) { list.push(el('h2', { textContent: n.subject || 'No subject' })); topic = undefined; }
    if (n.topic !== topic) list.push(el('h3', { textContent: n.topic || 'No topic' }));
    ({ subject, topic } = n);
    const unsaved = drafts.has(n.slug);
    const link = el('a', { href: n.unsaved ? editLink(n.slug) : noteLink(n) },
      el('span', { textContent: n.title || 'New note' }),
      el('small', { textContent: unsaved ? 'Unsaved' : n.mark, className: unsaved ? 'warn' : '' }), ...(n.unsaved ? [] : [dot(n.mark, (unsaved || !n.mark) && MARKS[n.mark])]));
    if ([noteLink(n), editLink(n.slug)].includes(location.hash)) link.setAttribute('aria-current', 'page');
    list.push(link);
  }
  const at = focusIn($('list'));
  $('list').replaceChildren(...list);
  focusAgain($('list'), at);
  $('map-link')?.setAttribute('aria-current', route()[0] === 'map' ? 'page' : 'false'); // for some minutes after an update a browser may still have the old page

  const message = loadError || (isPublic && 'Anyone can read this library. Make the repository private on GitHub.')
    || (!found.length && (words.length ? 'No note matches.' : 'No notes yet. Add your first one.')) || '';
  $('list-message').replaceChildren(message, ...(loadError ? [' ', el('button', { className: 'plain', textContent: 'Try again', onclick: () => refresh() })] : []));
  $('list-message').className = loadError || isPublic ? 'warn' : '';
}

$('search').addEventListener('input', drawList);

// ---- Pages: #note/<slug>, #edit/<slug>, #new, #new/<title>, #which/<name>, #map, #map/<subject and topic> ----

const editLink = slug => (slug ? `#edit/${encodeURIComponent(slug)}` : '#new');

function route() {
  const [page, slug = ''] = location.hash.slice(1).split('/');
  try { return [page, decodeURIComponent(slug)]; } catch { return ['', '']; }
}

const canEdit = slug => readDraft(slug) || (notes.has(slug) && !notes.get(slug).cut); // saving a cut text would lose the rest

function show() {
  leaveEditor();
  const [page, slug] = route();
  const note = notes.get(slug);
  $('app').dataset.page = page;
  const named = ['new', 'which'].includes(page) && slug ? notesNamed(slug).length : 0;
  if (named && (page === 'new' ? !readDraft('') : named === 1)) location.replace(linkTo(slug).href); // that note is there by now
  else if (page === 'new') openEditor('', slug);
  else if (page === 'edit' && canEdit(slug)) openEditor(slug);
  else if (named) showWhich(slug);
  else if (page === 'map') showMap(slug);
  else if (note) showNote(note);
  else $('main').replaceChildren(backLink(), el('p', { className: 'quiet', textContent: page ? loadError || 'This note is not here.' : 'Choose a note from the list.' }));
}

window.addEventListener('hashchange', () => {
  if ($('app').hidden) return;
  drawList(); show();
  $('main').focus({ preventScroll: true }); scrollTo(0, 0);
});

const backLink = () => el('a', { className: 'back', href: '#', textContent: '‹ All notes' });

// ---- Reading a note ----

const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const formula = (name, level, sign, rule) => ({ // `sign` finds where one may start
  name, level,
  start: src => { const at = src.search(sign); return at < 0 ? undefined : at; },
  tokenizer: src => { const found = rule.exec(src); return found ? { type: name, raw: found[0], tex: found[1] ?? found[2] } : undefined; },
  renderer: token => `<span data-formula="${level}">${escape(token.tex)}</span>`,
});
marked.use({ extensions: [
  formula('formulaBlock', 'block', /^\$\$/m, /^\$\$([\s\S]+?)\$\$[ \t]*(?:\n|$)/),
  { name: 'noteLink', level: 'inline',
    start: src => { const at = src.indexOf('[['); return at < 0 ? undefined : at; },
    tokenizer: src => { const found = /^\[\[([^[\]\n]+)\]\](?!\()/.exec(src); return found?.[1].trim() ? { type: 'noteLink', raw: found[0], to: found[1].trim() } : undefined; },
    renderer: token => `<span data-note>${escape(token.to)}</span>` },
  formula('formulaInline', 'inline', /\$/, /^(?:\$\$([^$\n]+)\$\$|\$(?!\s)([^$\n]*[^$\s])\$(?!\d))/), // "$5 and $10" stays text
] });

function render(body) {
  const page = DOMPurify.sanitize(marked.parse(body), {
    RETURN_DOM_FRAGMENT: true, SANITIZE_NAMED_PROPS: true,
    FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select'], FORBID_ATTR: ['style', 'srcset'],
  });
  for (const node of page.querySelectorAll('[data-formula]')) {
    const displayMode = node.dataset.formula === 'block';
    katex.render(node.textContent, node, { output: 'mathml', displayMode, throwOnError: false });
  }
  for (const link of page.querySelectorAll('a[href]:not(svg a)')) {
    const path = pathInLibrary(link.getAttribute('href'));
    if (path.startsWith('files/')) link.replaceWith(...link.querySelectorAll('img'), ...fileButton(path, link.textContent.trim()));
  }
  for (const link of page.querySelectorAll('a, area')) { // attributes, because links inside drawings have no such properties
    link.setAttribute('target', '_blank'); link.setAttribute('rel', 'noopener noreferrer');
  }
  for (const node of page.querySelectorAll('[data-note]')) node.replaceWith(linkTo(node.textContent));
  for (const pre of page.querySelectorAll('pre')) pre.tabIndex = 0; // so the keyboard can scroll long lines
  for (const img of page.querySelectorAll('img')) {
    const src = img.getAttribute('src') ?? '';
    img.removeAttribute('src');
    loadPicture(src).then(url => { img.src = url; }, e => img.replaceWith(el('em', { className: 'warn', textContent: `Picture ${src} not shown: ${e.message}` })));
  }
  return page;
}

const kind = path => path.split('.').pop().toLowerCase();
const pathInLibrary = link => { // '' when it leads somewhere else, also by way of an encoded "../"
  try {
    const url = new URL(link, 'https://library/notes/'), path = decodeURIComponent(url.pathname.slice(1));
    return url.host === 'library' && !path.split('/').includes('..') ? path : '';
  } catch { return ''; }
};

function fetchFile(path) {
  if (!fetched.has(path)) {
    const type = PICTURES[kind(path)] ?? (kind(path) === 'pdf' ? 'application/pdf' : 'application/octet-stream');
    const loading = library.file(path).then(data => URL.createObjectURL(new Blob([data], { type })));
    loading.catch(() => fetched.delete(path));
    fetched.set(path, loading);
  }
  return fetched.get(path);
}

async function loadPicture(src) {
  if (src.startsWith('data:image/')) return src;
  const path = pathInLibrary(src);
  if (!path) throw new Error('it is on another website.');
  if (!PICTURES[kind(path)]) throw new Error('this kind of picture is not supported.');
  return fetchFile(path);
}

// Attached files are only ever downloaded. A web page or drawing opened inside the app could read the key.
function fileButton(path, name) {
  const status = el('small', { role: 'status' }), file = path.split('/').pop();
  const button = el('button', { type: 'button', className: 'file', textContent: name || file, onclick: async () => {
    button.disabled = true; status.className = 'quiet'; status.textContent = ' Getting it…';
    try {
      el('a', { href: await fetchFile(path), download: file }).click();
      status.textContent = '';
    } catch (e) { status.className = 'warn'; status.textContent = ` Not downloaded: ${e.message}`; }
    button.disabled = false;
  } });
  return [button, status];
}

function showNote(note) {
  const unsaved = readDraft(note.slug);
  let page;
  try { page = render(note.body); } catch { page = el('pre', { tabIndex: 0, textContent: note.body }); } // better plain than not at all
  $('main').replaceChildren(
    backLink(),
    el('div', { className: 'bar' }, el('span', { textContent: note.topic }),
      note.cut && !unsaved ? el('span', { className: 'warn', textContent: 'Too long to edit here' })
        : el('a', { className: 'button', href: editLink(note.slug), textContent: unsaved ? 'Continue editing' : 'Edit' })),
    ...(unsaved ? [el('p', { className: 'warn', textContent: 'You have an unsaved edit of this note. Below is the last saved version.' })] : []),
    el('h1', { textContent: note.title }),
    ...(note.cut ? [] : [markButtons(note)]),
    el('div', { className: 'beside' }, el('article', {}, page), webOf(note)));
}

// ---- What I know: the marks and the map ----

function markButtons(note, problem = '') {
  const home = library, { slug } = note, job = `mark:${repo}:${slug}`, busy = saving.has(job); // still on its way, also when this page was left and opened again
  const status = el('small', { role: 'status', className: problem ? 'warn' : 'quiet', textContent: problem || (busy ? 'Saving…' : '') });
  const buttons = Object.keys(MARKS).filter(Boolean).map(mark => el('button', { type: 'button', disabled: busy, ariaPressed: String(note.mark === mark), onclick: async event => {
    for (const b of buttons) b.disabled = true;
    status.className = 'quiet'; status.textContent = 'Saving…'; saving.add(job);
    let saved, words = '';
    try {
      saved = await saveMark(home, note, note.mark === mark ? '' : mark); // pressing it again takes the mark away
      countSave();
    } catch (e) { words = `Mark not saved: ${e.message}`; }
    saving.delete(job);

    const inPlace = document.activeElement === document.body || status.parentNode.contains(document.activeElement);
    const [page, open] = route(), here = home === library && page === 'note' && open === slug;
    if (words && !here) alert(`${note.title}: ${words}`); // the reader went elsewhere meanwhile
    if (!library || $('app').hidden) return;
    const newest = notes.get(slug) === note; // if not: signed out and in again, or something newer came in meanwhile
    if (saved && newest) { notes.set(slug, saved); drawList(); }
    if (saved && (!newest || loadError)) refresh();
    if (saved && newest && (page === 'map' || (here && withMark(saved, '') !== withMark(note, '')))) return show(); // the text is newer too
    if (page !== 'note' || !notes.has(open)) return;
    swap('aside', webOf(notes.get(open))); // only what shows marks, so the reader keeps their place
    if (open !== slug) return;
    const fresh = markButtons(notes.get(slug), here ? words : '');
    $('main').querySelector('.marks')?.replaceWith(fresh);
    if (event.detail === 0 && inPlace) fresh.querySelector(`[data-mark="${mark}"]`).closest('button').focus({ preventScroll: true }); // pressed with the keyboard
  } }, dot(mark), MARKS[mark]));
  return el('div', { className: 'marks', role: 'group', ariaLabel: 'How well do you know this?' }, ...buttons, status);
}

// The mark always goes onto the newest version, so a change from the other device is never lost.
async function saveMark(library, note, mark) {
  const shown = note.mark;
  for (;;) {
    const text = withMark(note, mark);
    try { return parse({ slug: note.slug, text, sha: await library.save(note.slug, text, note.sha) }); } catch (e) {
      if (!e.clash) throw e;
      if (!e.theirs) throw new Error('this note was deleted on another device.');
      note = parse({ slug: note.slug, ...e.theirs });
      if (!mark && note.mark !== shown) return note; // the reader took away the old mark, not this new one
    }
  }
}

function webOf(note) { // this note and the ones linked with it, shown beside it on wide screens and below it on others
  const lines = linked().filter(pair => pair.includes(note)), near = [note, ...lines.flat().filter(n => n !== note)];
  return el('aside', { hidden: !lines.length }, el('h2', { textContent: 'Linked notes' }),
    drawWeb(near, lines, { width: 280, height: Math.max(160 + 44 * lines.length, roomFor(near, 280)), label: 'Linked notes', here: note, linkTo: noteLink }));
}

const screen = () => [document.documentElement.clientWidth, document.documentElement.clientHeight]; // unlike innerHeight, this stays the same when a phone hides its address bar
let drawnFor = String(screen()), redraw;
window.addEventListener('resize', () => {
  if (String(screen()) === drawnFor) return;
  drawnFor = String(screen()); clearTimeout(redraw);
  redraw = setTimeout(() => { if (route()[0] === 'map' && !$('app').hidden) show(); }, 150);
});

const VIEWS = { topics: 'Topics', web: 'Whole web' };
let view = null; try { view = localStorage.getItem('view'); } catch { /* the start of the app explains it */ }

// All topics as bubbles, or (with the address of a topic) one topic with its notes. Or every note in one web.
function showMap(address) {
  const all = [...notes.values()].sort((a, b) => a.subject.localeCompare(b.subject) || a.topic.localeCompare(b.topic) || a.title.localeCompare(b.title));
  const keyOf = n => `${n.subject}\n${n.topic}`, topics = Map.groupBy(all, keyOf), one = topics.get(address), several = new Set(all.map(n => n.subject)).size > 1;
  const inFull = n => `${n.subject || 'No subject'}: ${n.topic || 'No topic'}`, shared = n => [...topics.values()].filter(([other]) => other.topic === n.topic).length > 1;
  const nameOf = ([n]) => (shared(n) ? inFull(n) : n.topic || 'No topic');

  const narrow = !matchMedia('(min-width: 761px)').matches, [, high] = screen(), lines = linked(); // the same width as in style.css
  const wide = $('main').clientWidth - (narrow ? 36 : 80), room = high - (narrow ? 205 : one ? 225 : 175); // what is left below the title and the switch
  const scaleFor = need => [1.5, 1.4, 1.3, 1.2, 1.1, 1].find(s => need(wide / s) * s <= room); // as big as fits without scrolling; letters never get smaller than normal
  const web = (need, items, pairs, props) => {
    const scale = scaleFor(need) ?? 1, width = Math.round(wide / scale);
    return drawWeb(items, pairs, { width, height: Math.round(Math.max(need(width), room / scale)), linkTo: item => (item.notes ? `#map/${encodeURIComponent(item.key)}` : noteLink(item)), ...props });
  };
  const forNotes = some => width => Math.max(110, some.length * 17000 / width, roomFor(some, width));
  const pairsOf = endOf => { // the lines between what the notes belong to, each once
    const pairs = lines.map(pair => pair.map(endOf)).filter(([a, b]) => a !== b);
    return pairs.filter(([a, b], i) => pairs.findIndex(pair => pair.includes(a) && pair.includes(b)) === i);
  };
  const oneTopic = () => {
    const near = new Map([...topics].map(([key, some]) => [key, { key, title: nameOf(some), notes: some, r: SMALL.r }]));
    const pairs = pairsOf(n => (one.includes(n) ? n : near.get(keyOf(n)))).filter(pair => pair.some(end => !end.notes)), below = [...new Set(pairs.flat().filter(end => end.notes))];
    return web(width => forNotes(one)(width) + belowHeight(below.length, width), one, pairs, { below, label: nameOf(one), keep: address });
  };
  const allTopics = () => { // big bubbles with their names inside when they fit on the screen, otherwise small ones
    const radius = width => Math.max(47, Math.min(64, width / 6)), big = width => { const size = 2 * radius(width) + 16; return Math.max(size, topics.size * size ** 2 * 2.6 / width); };
    const scale = scaleFor(big), r = scale && Math.floor(radius(wide / scale)), inside = !!scale && [...topics.values()].every(some => fitsIn(nameOf(some), r));
    const bubbles = new Map([...topics].map(([key, some]) => [key, { key, title: nameOf(some), notes: some, inside, r: inside ? r : SMALL.r }]));
    const items = [...bubbles.values()], small = width => Math.max(topics.size * SMALL.wide * SMALL.high * 1.5 / width, roomFor(items, width));
    return web(inside ? big : small, items, pairsOf(n => bubbles.get(keyOf(n))), { label: 'Topics and their links', keep: 'topics' });
  };

  const parts = [one ? el('a', { className: 'back up', href: '#map', textContent: '‹ What I know' }) : backLink(), el('h1', { textContent: one ? nameOf(one) : 'What I know' })];
  if (loadError || !all.length) parts.push(el('p', { className: loadError ? 'warn' : 'quiet', textContent: loadError ? `${loadError}${all.length ? ' This may not be the newest.' : ''}` : 'No notes yet.' }));
  if (all.length && address && !one) parts.push(el('p', { className: 'quiet', textContent: 'This topic is not here any more.' }));
  if (one) parts.push(oneTopic());
  else if (all.length) {
    const shown = Object.hasOwn(VIEWS, view) ? view : matchMedia('(pointer: coarse)').matches ? 'topics' : 'web'; // a phone starts with the topics, also when it is turned
    parts.push(el('div', { className: 'marks views', role: 'group', ariaLabel: 'How to show your notes' }, ...Object.entries(VIEWS).map(([name, textContent]) => el('button', { type: 'button', textContent, ariaPressed: String(name === shown), onclick: () => {
      view = name; try { localStorage.setItem('view', name); } catch { /* no room: chosen again next time */ }
      if (address) history.replaceState(null, '', '#map');
      show();
    } }))),
    shown === 'topics' ? allTopics() : web(forNotes(all), all, lines, { label: 'All notes and their links', keep: 'web' }),
    el('table', { className: 'totals' },
      el('thead', {}, el('tr', {}, el('th', { scope: 'col', textContent: 'Topic' }), ...Object.entries(MARKS).map(([mark, name]) => el('th', { scope: 'col' }, dot(mark), name)))),
      ...[['tbody', [...topics.values()].map(some => [several ? inFull(some[0]) : some[0].topic || 'No topic', some])], ['tfoot', [['All notes', all]]]].map(([part, rows]) => el(part, {}, ...rows.map(([name, some]) =>
        el('tr', {}, el('th', { scope: 'row', textContent: name }), ...Object.keys(MARKS).map(mark => el('td', { textContent: some.filter(n => n.mark === mark).length }))))))));
    if (narrow) parts.push(...['forgot', 'rusty', '', 'know it'].flatMap(mark => {
      const some = all.filter(n => n.mark === mark);
      return some.length ? [el('h2', {}, dot(mark), `${MARKS[mark]} (${some.length})`), el('ul', { className: 'choices' }, ...some.map(n => el('li', {}, el('a', { href: noteLink(n), textContent: n.title }))))] : [];
    }));
  }
  const at = focusIn($('main'));
  $('main').replaceChildren(...parts); // all at once, so the reader keeps their place
  focusAgain($('main'), at);
}

// ---- Adding files ----

const picker = (textContent, multiple, use) => {
  const input = el('input', { type: 'file', hidden: true, multiple, onchange: () => { const files = [...input.files]; input.value = ''; if (files.length) use(files); } });
  return [el('button', { type: 'button', className: 'plain', textContent, onclick: () => input.click() }), input];
};

// Sends one file to the library and returns the line that shows it in a note.
async function attach(library, file, keepOriginal) {
  if (!file.size) throw new Error('it is empty.');
  const name = file.name.replace(/\.\w+$/, '');
  const type = Object.keys(PICTURES).find(k => PICTURES[k] === file.type) ?? /\.(\w+)$/.exec(file.name)?.[1].toLowerCase();
  const data = type === 'jpg' && !keepOriginal ? await shrink(file) : file;
  const size = Math.round(data.size / 1e6);
  if (size > 100) throw new Error(`it is ${size} MB, and GitHub takes 100 MB at most.`);
  // shortcut: over 25 MB it only asks, set a firm limit once bigger files have been tried on a phone
  if (size > 25 && !confirm(`${file.name} is ${size} MB. Over 25 MB it may fail, and it fills the library fast. Try anyway?`)) throw new Error('it is over 25 MB.');
  const path = await library.add(fileName(name) + (type ? `.${type}` : ''), data);
  const label = name.replace(/[\\[\]`*_<>$~\s]+/g, ' ').trim() || 'file'; // signs that mean something in a note
  return PICTURES[type] ? `![${label}](../${path})` : `[${label}${type ? `.${type}` : ''}](../${path})`;
}

async function shrink(photo) {
  if (photo.size < 1e6) return photo;
  try {
    const picture = await createImageBitmap(photo);
    const scale = Math.min(1, 3200 / Math.max(picture.width, picture.height));
    const canvas = el('canvas', { width: Math.round(picture.width * scale), height: Math.round(picture.height * scale) });
    const pen = canvas.getContext('2d');
    pen.imageSmoothingQuality = 'high';
    pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
    picture.close();
    const small = await new Promise(done => canvas.toBlob(done, 'image/jpeg', 0.85));
    return small?.size < photo.size ? small : photo;
  } catch { return photo; } // damaged, or too big for this device: the original is better than nothing
}

// ---- Editing a note ----

const BLANK = { title: '', subject: '', topic: '', head: [], old: [], body: TEMPLATE };
const saving = new Set(); // drafts this tab is sending to GitHub right now
let leaveEditor = () => {};

// A draft has one place on this device, so only one editor in this browser may use it at a time. The browser's own
// lock guards that: it is held until the editor is left and its save has finished, or until another tab takes over.
async function openEditor(slug, title = '') {
  const key = draftKey(slug), left = new AbortController(), before = saves;
  leaveEditor = () => left.abort();

  const ask = async (options, waited) => {
    let editor, lost;
    try {
      return await navigator.locks.request(key, options, async lock => {
        if (!lock) return 'busy';
        if (waited && before === saves) { // another tab had it and may have saved a newer version
          try { const loaded = await library.load(); if (loaded && !left.signal.aborted) take(loaded); } catch { /* a clash would show it later */ }
        }
        if (left.signal.aborted || lost) return;
        const note = slug ? notes.get(slug) : { ...BLANK, title };
        if (slug ? !canEdit(slug) : title && !readDraft('') && notesNamed(title).length) { setTimeout(show); return; } // deleted, too long or already written by now
        drawList();
        await new Promise(release => { editor = showEditor(slug, note, key, left.signal, release); });
      });
    } catch (e) {
      if (e.name !== 'AbortError') throw e;
      lost = true;
      if (editor) editor.takenOver();
      else if (!left.signal.aborted) ask({ signal: left.signal }, true); // taken while still loading, so wait again
    }
  };

  if (await ask({ ifAvailable: true }) !== 'busy' || left.signal.aborted) return;
  const mine = saving.has(key);
  $('main').replaceChildren(backLink(), el('h1', { textContent: 'One moment' }),
    el('p', { id: 'waiting', role: 'status', textContent: `${mine ? 'Your last edit is still being saved.' : 'This is being edited in another tab, or still being saved there.'} It opens here as soon as that is done.` }),
    ...(mine ? [] : [el('button', { type: 'button', textContent: 'Edit here instead', onclick: () => ask({ steal: true }) })]));
  ask({ signal: left.signal }, true);
}

function showEditor(slug, note, key, left, release) {
  let taken = false;
  const home = library;
  left.addEventListener('abort', () => { if (!saving.has(key)) release(); });
  const unfinished = readDraft(slug);
  // `was` is the title in the version this edit replaces. Edits from before the app knew old names have neither of the two.
  const draft = { old: splitHead(unfinished?.head ?? []).names, was: slug && note?.title, ...(unfinished ?? note) };
  const status = el('p', { role: 'status' });
  const clash = el('section', { className: 'clash', hidden: true });
  const fields = el('fieldset');
  const say = (text, bad) => { status.textContent = text; status.className = bad ? 'warn' : 'quiet'; };
  const kept = () => (unkept.has(key) ? 'This device has no room to keep drafts. Save before you close this page.' : stored(key) ? 'Not saved yet. Your edit is kept on this device.' : '');

  const changed = () => {
    keepDraft(key, draft); say(kept(), unkept.has(key));
    if (home === library) drawList();
  };
  const field = (name, label, props = {}) => {
    const input = el(name === 'body' ? 'textarea' : 'input', { id: `edit-${name}`, value: draft[name], ...props });
    input.addEventListener('input', () => { draft[name] = input.value; changed(); });
    return el('div', { className: name }, el('label', { htmlFor: input.id, textContent: label }), input);
  };
  const choices = name => {
    const list = el('datalist', { id: `known-${name}` }, ...[...new Set([...notes.values()].map(n => n[name]))].filter(Boolean).map(value => el('option', { value })));
    return list;
  };
  const withChoices = (name, label) => {
    const box = field(name, label);
    box.querySelector('input').setAttribute('list', `known-${name}`);
    box.append(choices(name));
    return box;
  };

  // `sent` is the draft as it was when the save began. Anything newer in its place stays. No `saved` means deleted.
  const finish = (name, saved, sent) => {
    if (stored(key) === sent) dropDraft(key);
    if (home !== library) { // signed out meanwhile, and maybe back in
      if (library && !$('app').hidden) refresh();
      return;
    }
    countSave();
    if (saved) notes.set(name, parse({ slug: name, ...saved })); else notes.delete(name);
    if (form.isConnected) return location.replace(saved ? `#note/${encodeURIComponent(name)}` : '#');
    drawList(); // the reader went elsewhere meanwhile, so leave them there
    if (route()[0] === 'note') show();
  };

  // For anything that talks to GitHub: the editor is switched off, and the draft stays with this tab, until it is over.
  async function busy(words, job) {
    fields.disabled = clash.hidden = true; say(words);
    saving.add(key);
    try { await job(); } catch (e) {
      if (taken) return takenOver();
      fields.disabled = false;
      if (e.clash) showClash(e.theirs);
      else {
        say(`${e.message} ${kept()}`, true);
        if (e.status === 401) status.append(' ', el('button', { type: 'button', className: 'plain', textContent: 'Sign in again', onclick: () => signOut() }));
        if (e.changed && home === library) refresh();
      }
    } finally {
      saving.delete(key);
      if (left.aborted) release();
    }
  }

  function save() {
    if (!draft.title.trim()) { say('Give the note a title first.', true); $('edit-title').focus(); return; }
    if (/[[\]]/.test(draft.title)) { say('A title cannot contain [ or ], because links to this note would not work.', true); $('edit-title').focus(); return; }
    return busy('Saving…', async () => {
      for (;;) {
        const text = build(draft), tried = draft.tried ?? [], version = await versionOf(text);
        if (taken) return takenOver();
        Object.assign(draft, { tried: [...new Set([...tried, version])], named: draft.named ?? draft.title }); // in case the answer gets lost
        keepDraft(key, draft);
        const sent = stored(key);
        try {
          const [name, sha] = slug ? [slug, await home.save(slug, text, draft.sha, tried)] : await saveNew(home, draft.named, text, tried);
          return finish(name, { text, sha }, sent);
        } catch (e) {
          if (!e.theirs || !await onlyMarked(e.theirs)) throw e;
          goOnFrom(e.theirs);
        }
      }
    });
  }

  // Whether the other device changed nothing but the mark since the version this edit started from, or since one this edit sent whose answer got lost.
  async function onlyMarked(theirs) {
    const plain = version => withMark(parse({ slug, ...version }), '');
    for (const sha of [draft.sha, ...draft.tried]) {
      try { if (plain({ text: await home.version(sha) }) === plain(theirs)) return true; } catch { /* it never arrived, or GitHub can't be reached: not sure, so ask */ }
    }
    return false;
  }

  // This edit now replaces their version. It did not show these lines, so the newest mark stays, and every name either version had.
  // What this edit sent before that is no longer its own: if one of those comes back, the other device brought it back.
  function goOnFrom(theirs) {
    const { head, old, title } = parse({ slug, ...theirs });
    Object.assign(draft, { head, old: [...draft.old, draft.was ?? '', ...old], was: title, sha: theirs.sha, tried: [] });
  }

  function remove() {
    const sent = stored(key);
    if (!confirm(`Delete "${note.title}" on all your devices? GitHub keeps the last saved version, so that can be brought back.${sent ? ' Your unsaved edit can not.' : ''}`)) return;
    busy('Deleting…', async () => {
      await home.remove(slug, draft.sha); // the version this editor started from: a newer one was never on the screen
      finish(slug, null, sent);
    });
  }

  const addFiles = files => busy('', async () => {
    const problems = [];
    let status;
    for (const file of files) {
      try {
        const line = !taken && (say(`Adding ${file.name}…`), await attach(home, file, original.checked));
        if (taken) throw new Error('another tab took over this note.');
        insert(line);
      } catch (e) {
        problems.push(`${file.name} was not added: ${e.message}`);
        if (e.status === 401) status = 401;
      }
    }
    if (!problems.length) { fields.disabled = false; return changed(); }
    if (left.aborted || taken) alert(`${note.title || 'New note'}: ${problems.join('\n')}`); // this editor can no longer show it
    throw Object.assign(new Error(problems.join(' ')), { status });
  });

  function insert(line) { // as its own paragraph, below the line with the cursor
    const at = `${box.value}\n`.indexOf('\n', box.selectionEnd);
    const above = box.value.slice(0, at), below = box.value.slice(at);
    box.setRangeText((above.endsWith('\n\n') || !above ? '' : above.endsWith('\n') ? '\n' : '\n\n') + line + (/^\n[^\n]/.test(below) ? '\n' : ''), at, at, 'end');
    draft.body = box.value; changed();
  }

  const startFrom = ([file]) => busy('', async () => { // a text file becomes a new note
    const text = (await file.text()).replace(/\r\n?/g, '\n');
    if (file.size > 5e5 || /[\0\uFFFD]/.test(text)) throw new Error(`${file.name} is ${file.size > 5e5 ? 'too long' : 'not plain text (UTF-8)'}, so it cannot become a note. You can add it to a note as a file.`);
    if (taken) return takenOver();
    fields.disabled = false;
    if (stored(key) && !confirm('Replace what is in the editor now with this file?')) return say(kept());
    const name = file.name.replace(/\.\w+$/, ''), { title, subject, topic, head, old, body } = parse({ slug: name, text });
    const heading = title === name && /^# +(.+)\n*/.exec(body);
    Object.assign(draft, { title: heading ? heading[1].replace(/[*_`]/g, '').trim() : title, subject, topic, head, old, body: heading ? body.slice(heading[0].length) : body });
    for (const name of [...FIELDS, 'body']) fields.querySelector(`#edit-${name}`).value = draft[name];
    changed();
  });

  function takenOver() {
    taken = fields.disabled = clash.hidden = true;
    say('This is now being edited in another tab, so typing here is switched off.', true);
  }

  function showClash(theirs) {
    say(kept(), true);
    clash.replaceChildren(
      el('h2', { textContent: theirs ? 'This note also changed on another device' : 'This note was deleted on another device' }),
      el('p', { textContent: theirs ? 'Here is the other version. Yours is still in the editor below. Copy over anything you want to keep, then choose one.' : 'Your version is still in the editor below.' }),
      ...(theirs ? [el('pre', { tabIndex: 0, textContent: theirs.text })] : []),
      el('div', { className: 'bar' },
        el('button', { type: 'button', textContent: 'Save mine', onclick: () => {
          if (theirs) goOnFrom(theirs); else draft.sha = undefined;
          keepDraft(key, draft); save();
        } }),
        ...(theirs ? [el('button', { type: 'button', className: 'plain', textContent: 'Keep the other version', onclick: () => {
          if (confirm('Throw away your unsaved edit and keep the other version?')) finish(slug, theirs, stored(key));
        } })] : [])));
    clash.hidden = false;
    clash.scrollIntoView({ block: 'start' });
  }

  const body = field('body', 'Note', { rows: 22 }), box = body.querySelector('textarea');
  const original = el('input', { type: 'checkbox' });
  fields.append(
    ...(slug ? [] : picker('Start from a .md file', false, startFrom)),
    field('title', 'Title'),
    el('div', { className: 'pair' }, withChoices('subject', 'Subject'), withChoices('topic', 'Topic')),
    body,
    el('div', { className: 'bar' }, ...picker('Add pictures or files', true, addFiles), el('label', {}, original, ' Keep original photos')),
    el('div', { className: 'bar' },
      el('button', { textContent: 'Save' }),
      el('button', { type: 'button', className: 'plain', textContent: 'Cancel', onclick: () => {
        if (stored(key) && !confirm('Throw away this unsaved edit?')) return;
        dropDraft(key);
        location.hash = notes.has(slug) ? `note/${encodeURIComponent(slug)}` : '';
      } }),
      ...(slug && note ? [el('button', { type: 'button', className: 'plain delete', textContent: 'Delete note', onclick: remove })] : [])));
  const form = el('form', { id: 'editor', onsubmit: event => { event.preventDefault(); save(); } }, status, clash, fields);
  const wanted = !slug && unfinished && note.title && sameName(note.title) !== sameName(draft.title);
  const unsure = !slug && note.title && loadError;
  say(wanted ? `This is your unfinished new note. Save or cancel it first, then start "${note.title}".`
    : unsure ? `${loadError} So the app could not check whether this note already exists on another device.` : kept(), unkept.has(key) || unsure);
  $('main').replaceChildren(backLink(), el('h1', { textContent: slug ? 'Edit note' : 'New note' }), form);
  return { takenOver };
}

function fileName(title) {
  let base = title.normalize().toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
  base = [...base].slice(0, 60).join('') || 'note';
  if (/^(con|prn|aux|nul|(com|lpt)[\d¹²³])$/.test(base)) base += '-note'; // Windows cannot store files with these names
  return base;
}

async function saveNew(library, title, text, tried) {
  const base = fileName(title);
  for (let n = 1; ; n++) {
    const slug = n > 1 ? `${base}-${n}` : base;
    try { return [slug, await library.save(slug, text, undefined, tried)]; } catch (e) { if (!e.clash) throw e; } // name taken by another note
  }
}

// ---- Start ----

let saved;
try { saved = JSON.parse(localStorage.getItem('library')); } catch (e) {
  document.body.textContent = 'This browser blocks storage for this site, so the app cannot keep your key or your unsaved edits. Allow site data for this address, then reload.';
  throw e;
}
if (saved) {
  repo = saved.repo;
  library = openLibrary(repo, saved.key);
  $('list-message').textContent = 'Opening your notes…';
  $('app').hidden = false;
  $('library').textContent = repo;
  refresh();
} else showSignIn();
look();
