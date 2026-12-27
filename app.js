import { openLibrary, versionOf } from './store.js';
const { marked, DOMPurify, katex } = globalThis;

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};
const PICTURES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif' };
const TEMPLATE = '\n\n## When to use it\n\n\n\n## What goes wrong\n\n\n\n## Example\n\n```python\n\n```\n\n## Recall questions\n\n1. \n2. \n';

let library = null, repo = '', notes = new Map(), pictures = new Map(), loadError = '', isPublic = false, saves = 0;

// ---- Note files: a few "name: value" lines between --- marks, then the text ----

const FIELDS = ['title', 'subject', 'topic'];

function parse({ slug, text, sha, cut }) {
  text = text.replace(/^\uFEFF/, ''); // Windows programs may add this invisible mark
  const found = /^---\r?\n(?=[\w-]+:)([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  const head = found ? found[1].split(/\r?\n/) : [];
  const get = name => {
    const value = head.find(line => line.startsWith(name + ':'))?.slice(name.length + 1).trim() ?? '';
    try { return value.startsWith('"') ? String(JSON.parse(value)) : value; } catch { return value; }
  };
  return {
    slug, sha, cut, head, body: text.slice(found?.[0].length ?? 0).replace(/^(?:[ \t]*\r?\n)+|\s+$/g, ''),
    title: get('title') || slug, subject: get('subject'), topic: get('topic'), mark: get('mark'),
  };
}

function build(note) {
  const quote = v => (/[:#"'[\]{}]|^[-?!&*|>%@`]/.test(v) ? JSON.stringify(v) : v);
  const others = note.head.filter(line => !FIELDS.some(name => line.startsWith(name + ':')));
  return ['---', ...FIELDS.map(name => `${name}: ${quote(note[name].trim())}`), ...others, '---', '', note.body.replace(/^(?:[ \t]*\n)+|\s+$/g, ''), ''].join('\n');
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
window.addEventListener('beforeunload', event => { if (unkept.size) event.preventDefault(); });

// ---- Signing in ----

function showSignIn(message = '') {
  leaveEditor();
  library = null;
  notes.clear(); pictures.clear();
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
  notes = new Map(loaded.notes.map(n => [n.slug, parse(n)]));
  isPublic = !loaded.isPrivate;
  loadError = '';
}

async function refresh() {
  const before = saves, from = library;
  try {
    const loaded = await from.load();
    if (from !== library || before !== saves) return; // signed out, or a save finished meanwhile: this answer is old
    take(loaded);
  } catch (e) {
    if (from !== library) return;
    if (e.status === 401 && !$('editor')) return signOut(e.message);
    loadError = e.message;
  }
  drawList();
  if (!$('editor')) show();
}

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
    const link = el('a', { href: n.unsaved ? editLink(n.slug) : `#note/${encodeURIComponent(n.slug)}` },
      el('span', { textContent: n.title || 'New note' }),
      el('small', { textContent: unsaved ? 'Unsaved' : n.mark, className: unsaved ? 'warn' : '' }));
    if (route()[1] === n.slug) link.setAttribute('aria-current', 'page');
    list.push(link);
  }
  $('list').replaceChildren(...list);

  const message = loadError || (isPublic && 'Anyone can read this library. Make the repository private on GitHub.')
    || (!found.length && (words.length ? 'No note matches.' : 'No notes yet. Add your first one.')) || '';
  $('list-message').replaceChildren(message, ...(loadError ? [' ', el('button', { className: 'plain', textContent: 'Try again', onclick: refresh })] : []));
  $('list-message').className = loadError || isPublic ? 'warn' : '';
}

$('search').addEventListener('input', drawList);

// ---- Pages: #note/<slug>, #edit/<slug>, #new ----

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
  if (page === 'new') openEditor('');
  else if (page === 'edit' && canEdit(slug)) openEditor(slug);
  else if (note) showNote(note);
  else $('main').replaceChildren(backLink(), el('p', { className: 'quiet', textContent: page ? 'This note is not here.' : 'Choose a note from the list.' }));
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
  for (const link of page.querySelectorAll('a, area')) { // attributes, because links inside drawings have no such properties
    link.setAttribute('target', '_blank'); link.setAttribute('rel', 'noopener noreferrer');
  }
  for (const pre of page.querySelectorAll('pre')) pre.tabIndex = 0; // so the keyboard can scroll long lines
  for (const img of page.querySelectorAll('img')) {
    const src = img.getAttribute('src') ?? '';
    img.removeAttribute('src');
    loadPicture(src).then(url => { img.src = url; }, e => img.replaceWith(el('em', { className: 'warn', textContent: `Picture ${src} not shown: ${e.message}` })));
  }
  return page;
}

async function loadPicture(src) {
  if (src.startsWith('data:image/')) return src;
  if (/^([a-z]+:|\/\/)/i.test(src)) throw new Error('it is on another website.');
  const path = decodeURIComponent(new URL(src, 'https://library/notes/').pathname.slice(1));
  const type = PICTURES[path.split('.').pop().toLowerCase()];
  if (!type) throw new Error('this kind of picture is not supported.');
  if (!pictures.has(path)) {
    const loading = library.file(path).then(data => URL.createObjectURL(new Blob([data], { type })));
    loading.catch(() => pictures.delete(path));
    pictures.set(path, loading);
  }
  return pictures.get(path);
}

function showNote(note) {
  const where = [note.topic, note.mark].filter(Boolean).join(', ');
  const unsaved = readDraft(note.slug);
  let page;
  try { page = render(note.body); } catch { page = el('pre', { tabIndex: 0, textContent: note.body }); } // better plain than not at all
  $('main').replaceChildren(
    backLink(),
    el('div', { className: 'bar' }, el('span', { textContent: where }),
      note.cut && !unsaved ? el('span', { className: 'warn', textContent: 'Too long to edit here' })
        : el('a', { className: 'button', href: editLink(note.slug), textContent: unsaved ? 'Continue editing' : 'Edit' })),
    ...(unsaved ? [el('p', { className: 'warn', textContent: 'You have an unsaved edit of this note. Below is the last saved version.' })] : []),
    el('h1', { textContent: note.title }),
    el('article', {}, page));
}

// ---- Editing a note ----

const BLANK = { title: '', subject: '', topic: '', head: [], body: TEMPLATE };
const saving = new Set(); // drafts this tab is sending to GitHub right now
let leaveEditor = () => {};

// A draft has one place on this device, so only one editor in this browser may use it at a time. The browser's own
// lock guards that: it is held until the editor is left and its save has finished, or until another tab takes over.
async function openEditor(slug) {
  const key = draftKey(slug), left = new AbortController(), before = saves;
  leaveEditor = () => left.abort();

  const ask = async (options, waited) => {
    let editor, lost;
    try {
      return await navigator.locks.request(key, options, async lock => {
        if (!lock) return 'busy';
        if (waited && before === saves) { // another tab had it and may have saved a newer version
          try { const loaded = await library.load(); if (!left.signal.aborted) take(loaded); } catch { /* a clash would show it later */ }
        }
        if (left.signal.aborted || lost) return;
        const note = slug ? notes.get(slug) : BLANK;
        if (slug && !canEdit(slug)) { setTimeout(show); return; } // deleted or too long by now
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
    el('p', { role: 'status', textContent: `${mine ? 'Your last edit is still being saved.' : 'This is being edited in another tab, or still being saved there.'} It opens here as soon as that is done.` }),
    ...(mine ? [] : [el('button', { type: 'button', textContent: 'Edit here instead', onclick: () => ask({ steal: true }) })]));
  ask({ signal: left.signal }, true);
}

function showEditor(slug, note, key, left, release) {
  let taken = false;
  const home = library;
  left.addEventListener('abort', () => { if (!saving.has(key)) release(); });
  const draft = readDraft(slug) ?? { ...note };
  const status = el('p', { role: 'status' });
  const clash = el('section', { className: 'clash', hidden: true });
  const fields = el('fieldset');
  const say = (text, bad) => { status.textContent = text; status.className = bad ? 'warn' : 'quiet'; };
  const KEPT = 'Not saved yet. Your edit is kept on this device.';

  const field = (name, label, props = {}) => {
    const input = el(name === 'body' ? 'textarea' : 'input', { id: `edit-${name}`, value: draft[name], ...props });
    input.addEventListener('input', () => {
      draft[name] = input.value;
      if (keepDraft(key, draft)) say(KEPT); else say('This device has no room to keep drafts. Save before you close this page.', true);
      drawList();
    });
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

  // `sent` is the draft as it was when the save began. Anything newer in its place stays.
  const finish = (name, saved, sent) => {
    if (stored(key) === sent) dropDraft(key);
    if (home !== library) { // signed out meanwhile, and maybe back in
      if (library && !$('app').hidden) refresh();
      return;
    }
    saves++;
    notes.set(name, parse({ slug: name, ...saved }));
    if (form.isConnected) return location.replace(`#note/${encodeURIComponent(name)}`);
    drawList(); // the reader went elsewhere meanwhile, so leave them there
    if (route()[0] === 'note') show();
  };

  async function save() {
    if (!draft.title.trim()) { say('Give the note a title first.', true); $('edit-title').focus(); return; }
    const text = build(draft), tried = draft.tried ?? [];
    fields.disabled = true; clash.hidden = true; say('Saving…');
    saving.add(key);
    try {
      const version = await versionOf(text);
      if (taken) return takenOver();
      Object.assign(draft, { tried: [...new Set([...tried, version])], named: draft.named ?? draft.title }); // in case the answer gets lost
      keepDraft(key, draft);
      const sent = stored(key);
      const [name, sha] = slug ? [slug, await home.save(slug, text, draft.sha, tried)] : await saveNew(home, draft.named, text, tried);
      finish(name, { text, sha }, sent);
    } catch (e) {
      if (taken) return takenOver();
      fields.disabled = false;
      if (e.clash) showClash(e.theirs);
      else {
        say(`${e.message} ${KEPT}`, true);
        if (e.status === 401) status.append(' ', el('button', { type: 'button', className: 'plain', textContent: 'Sign in again', onclick: () => signOut() }));
      }
    } finally {
      saving.delete(key);
      if (left.aborted) release();
    }
  }

  function takenOver() {
    taken = fields.disabled = clash.hidden = true;
    say('This is now being edited in another tab, so typing here is switched off.', true);
  }

  function showClash(theirs) {
    say(KEPT, true);
    clash.replaceChildren(
      el('h2', { textContent: theirs ? 'This note also changed on another device' : 'This note was deleted on another device' }),
      el('p', { textContent: theirs ? 'Here is the other version. Yours is still in the editor below. Copy over anything you want to keep, then choose one.' : 'Your version is still in the editor below.' }),
      ...(theirs ? [el('pre', { tabIndex: 0, textContent: theirs.text })] : []),
      el('div', { className: 'bar' },
        el('button', { type: 'button', textContent: 'Save mine', onclick: () => { draft.sha = theirs?.sha; keepDraft(key, draft); save(); } }),
        ...(theirs ? [el('button', { type: 'button', className: 'plain', textContent: 'Keep the other version', onclick: () => {
          if (confirm('Throw away your unsaved edit and keep the other version?')) finish(slug, theirs, stored(key));
        } })] : [])));
    clash.hidden = false;
    clash.scrollIntoView({ block: 'start' });
  }

  fields.append(
    field('title', 'Title'),
    el('div', { className: 'pair' }, withChoices('subject', 'Subject'), withChoices('topic', 'Topic')),
    field('body', 'Note', { rows: 22 }),
    el('div', { className: 'bar' },
      el('button', { textContent: 'Save' }),
      el('button', { type: 'button', className: 'plain', textContent: 'Cancel', onclick: () => {
        if (stored(key) && !confirm('Throw away this unsaved edit?')) return;
        dropDraft(key);
        location.hash = notes.has(slug) ? `note/${encodeURIComponent(slug)}` : '';
      } })));
  const form = el('form', { id: 'editor', onsubmit: event => { event.preventDefault(); save(); } }, status, clash, fields);
  if (readDraft(slug)) say(KEPT);
  $('main').replaceChildren(backLink(), el('h1', { textContent: slug ? 'Edit note' : 'New note' }), form);
  return { takenOver };
}

async function saveNew(library, title, text, tried) {
  let base = title.normalize().toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
  base = [...base].slice(0, 60).join('') || 'note';
  if (/^(con|prn|aux|nul|(com|lpt)[\d¹²³])$/.test(base)) base += '-note'; // Windows cannot store files with these names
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
