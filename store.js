// The only file that talks to GitHub. Notes are notes/<slug>.md, pictures are files/<name>.
const API = 'https://api.github.com';

const encode = text => btoa(Array.from(new TextEncoder().encode(text), b => String.fromCharCode(b)).join(''));
const decode = base64 => new TextDecoder().decode(Uint8Array.from(atob(base64.replace(/\s/g, '')), c => c.charCodeAt(0)));

const LOAD = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    isPrivate
    object(expression: "HEAD:notes") {
      ... on Tree { entries { name object { ... on Blob { oid text isTruncated } } } }
    }
  }
}`;

// GitHub names each version of a file by this hash of its content, so a version we sent can be recognised later.
export async function versionOf(text) {
  const bytes = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest('SHA-1', await new Blob([`blob ${bytes.length}\0`, bytes]).arrayBuffer());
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

  // Every note in one request.
  async function load() {
    const [owner, name] = repo.split('/');
    const { data, errors } = await call('/graphql', { method: 'POST', body: JSON.stringify({ query: LOAD, variables: { owner, name } }) });
    if (isLimit(errors?.[0]?.message)) throw new Error(SLOW_DOWN);
    if (errors || !data.repository) throw new Error(`GitHub can't open ${repo}. Check the name, and that the key covers this repository. (${errors?.[0]?.message})`);
    const entries = data.repository.object?.entries ?? [];
    return {
      isPrivate: data.repository.isPrivate,
      notes: entries.filter(e => e.name.endsWith('.md') && e.object?.text != null)
        .map(e => ({ slug: e.name.slice(0, -3), text: e.object.text, sha: e.object.oid, cut: e.object.isTruncated })),
    };
  }

  async function read(slug) {
    let found;
    try { found = await call(contents(`notes/${slug}.md`)); } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
    if (found.encoding !== 'base64') throw new Error('The version on GitHub is too long to show here.'); // over 1 MB GitHub sends no text
    return { text: decode(found.content), sha: found.sha };
  }

  // `sha` is the version the edit started from; leave it out for a new note. GitHub refuses the save if that
  // version is no longer the newest, so nothing is overwritten unseen: this throws { clash: true, theirs }.
  // `tried` lists versions sent earlier whose answer may have got lost. Finding one of those is not a clash.
  async function save(slug, text, sha, tried = []) {
    for (let attempt = 1; ; attempt++) {
      try {
        const body = JSON.stringify({ message: `${sha ? 'Update' : 'Add'} ${slug}`, content: encode(text), sha });
        return (await call(contents(`notes/${slug}.md`), { method: 'PUT', body })).content.sha;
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

  const file = path => call(contents(path), { headers: { Accept: 'application/vnd.github.raw+json' }, as: 'arrayBuffer', seconds: 300 });

  return { load, save, file };
}
