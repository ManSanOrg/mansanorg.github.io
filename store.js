// The only file that talks to GitHub. Notes are notes/<slug>.md, pictures are files/<name>.
const API = 'https://api.github.com';

const encode = data => new Promise((done, fail) => { // the browser's own encoder, because it copes with big files
  const reader = new FileReader();
  reader.onload = () => done(reader.result.slice(reader.result.indexOf(',') + 1));
  reader.onerror = () => fail(reader.error);
  reader.readAsDataURL(new Blob([data]));
});
const decode = base64 => new TextDecoder().decode(Uint8Array.from(atob(base64.replace(/\s/g, '')), c => c.charCodeAt(0)));

// GitHub names the whole folder by a hash too (its oid), so asking for that alone tells whether anything changed.
const query = more => `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { isPrivate object(expression: "HEAD:notes") { oid ${more} } head: object(expression: "HEAD") { ... on Commit { committedDate } } }
}`;
const LOOK = query(''), LOAD = query('... on Tree { entries { name object { ... on Blob { oid text isTruncated } } } }');

// GitHub names each version of a file by this hash of its content, so a version we sent can be recognised later.
export async function versionOf(data) {
  const blob = new Blob([data]);
  const hash = await crypto.subtle.digest('SHA-1', await new Blob([`blob ${blob.size}\0`, blob]).arrayBuffer());
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

const SLOW_DOWN = 'GitHub is asking us to slow down. Try again in a few minutes.';
const isLimit = text => /rate limit/i.test(text); // GitHub does not always say it in the status or the headers

// Each library keeps its own repository and key, so work that started in one can never end up in another.
export function openLibrary(repo, key) {
  async function call(path, { seconds = 30, as = 'json', ...options } = {}) {
    let res;
    try {
      res = await fetch(API + path, {
        cache: 'no-store', signal: AbortSignal.timeout(seconds * 1000), ...options,
        headers: { Authorization: `Bearer ${key}`, ...options.headers },
      });
      if (res.ok) return await res[as]();
    } catch {
      throw new Error("Can't reach GitHub. Check your connection.");
    }
    const busy = res.status === 429 || res.headers.has('retry-after') || res.headers.get('x-ratelimit-remaining') === '0'
      || isLimit(await res.text().catch(() => ''));
    const message = busy ? SLOW_DOWN : {
      401: 'GitHub does not accept this key. It may be mistyped, expired or cancelled.',
      403: 'This key can read your notes but not change them. It needs "Contents: read and write".',
      404: `GitHub can't find this in ${repo}, or the key does not cover it.`,
    }[res.status] || `GitHub answered with error ${res.status}. Try again later.`;
    throw Object.assign(new Error(message), { status: res.status });
  }

  const contents = path => `/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;

  // Right after a save, GitHub may still answer from a copy that does not have it. Such an answer is older than the save, by GitHub's own clock.
  let saved = NaN, until = 0; // for a minute only, in case a change was sent with a wrong clock
  const keepTime = commit => { saved = Date.parse(commit?.committer?.date); until = Date.now() + 60000; };

  // Every note in one request. With the `state` of an earlier answer it first asks for a few bytes. Returns null when there is nothing newer.
  async function load(state) {
    if (state && state === (await look(LOOK)).state) return null;
    const found = await look(LOAD);
    return found.time < saved && Date.now() < until ? null : found;
  }

  async function look(query) {
    const [owner, name] = repo.split('/');
    const { data, errors } = await call('/graphql', { method: 'POST', body: JSON.stringify({ query, variables: { owner, name } }) });
    if (isLimit(errors?.[0]?.message)) throw new Error(SLOW_DOWN);
    if (errors || !data.repository) throw new Error(`GitHub can't open ${repo}. Check the name, and that the key covers this repository. (${errors?.[0]?.message})`);
    const { isPrivate, object, head } = data.repository, entries = object?.entries ?? [];
    return {
      isPrivate, state: object && `${isPrivate} ${object.oid}`, time: Date.parse(head?.committedDate),
      notes: entries.filter(e => e.name.endsWith('.md') && e.object?.text != null)
        .map(e => ({ slug: e.name.slice(0, -3), text: e.object.text, sha: e.object.oid, cut: e.object.isTruncated })),
    };
  }

  async function find(path) {
    try { return await call(contents(path)); } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  }

  async function read(slug) {
    const found = await find(`notes/${slug}.md`);
    if (found && found.encoding !== 'base64') throw new Error('The version on GitHub is too long to show here.'); // over 1 MB GitHub sends no text
    return found && { text: decode(found.content), sha: found.sha };
  }

  const version = async sha => decode((await call(`/repos/${repo}/git/blobs/${sha}`)).content); // the text of one earlier version

  // `sha` is the version the edit started from; leave it out for a new note. GitHub refuses the save if that
  // version is no longer the newest, so nothing is overwritten unseen: this throws { clash: true, theirs }.
  // `tried` lists versions sent earlier whose answer may have got lost. Finding one of those is not a clash.
  async function save(slug, text, sha, tried = []) {
    const content = await encode(text);
    for (let attempt = 1; ; attempt++) {
      try {
        const body = JSON.stringify({ message: `${sha ? 'Update' : 'Add'} ${slug}`, content, sha });
        const done = await call(contents(`notes/${slug}.md`), { method: 'PUT', body });
        keepTime(done.commit);
        return done.content.sha;
      } catch (e) {
        if (![404, 409, 422].includes(e.status)) throw e;
        const theirs = await read(slug);
        if (theirs?.text === text) return theirs.sha; // an earlier try did arrive, only the answer got lost
        if (tried.includes(theirs?.sha)) sha = theirs.sha;
        else if (theirs?.sha !== sha) throw Object.assign(new Error('Changed on another device.'), { clash: true, theirs });
        if (attempt === 3) throw e; // same version, so another file was being saved at that moment
      }
    }
  }

  // Refused, like a save, when the note is no longer the version that was on the screen.
  async function remove(slug, sha) {
    for (let attempt = 1; ; attempt++) {
      try {
        keepTime((await call(contents(`notes/${slug}.md`), { method: 'DELETE', body: JSON.stringify({ message: `Delete ${slug}`, sha }) })).commit);
        return;
      } catch (e) {
        if (![404, 409, 422].includes(e.status)) throw e;
        const theirs = await find(`notes/${slug}.md`);
        if (!theirs) { // already gone, or hidden from this key
          if ((await look(LOAD)).notes.some(note => note.slug === slug)) throw e;
          return;
        }
        if (theirs.sha !== sha) throw Object.assign(new Error('This note was changed after this edit began, so it was not deleted. Save or cancel your edit, look at the newest version, then try again.'), { changed: true });
        if (attempt === 3) throw e;
      }
    }
  }

  // The name gets a piece of the file's version, so sending a file twice is harmless and no file replaces another.
  async function add(name, data) {
    const version = await versionOf(data), content = await encode(data);
    const path = `files/${name.replace(/(\.\w+)?$/, `-${version.slice(0, 8)}$1`)}`;
    for (let attempt = 1; ; attempt++) {
      try {
        await call(contents(path), { method: 'PUT', seconds: 600, body: JSON.stringify({ message: `Add ${name}`, content }) });
        return path;
      } catch (e) {
        if (e.status === 413) throw new Error('GitHub says it is too big.');
        if (![409, 422].includes(e.status)) throw e;
        if ((await find(path))?.sha === version) return path; // an earlier try did arrive
        if (e.status === 422) throw new Error('GitHub refused it. It may be too big.');
        if (attempt === 3) throw e;
      }
    }
  }

  const file = path => call(contents(path), { headers: { Accept: 'application/vnd.github.raw+json' }, as: 'arrayBuffer', seconds: 300 });

  return { load, version, save, remove, add, file };
}
