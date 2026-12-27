// The only file that talks to GitHub. Notes are notes/<slug>.md, pictures are files/<name>.
const API = 'https://api.github.com';
let repo = '', key = '';

export function connect(newRepo, newKey) { repo = newRepo; key = newKey; }

async function call(path, options = {}) {
  let res;
  try {
    res = await fetch(API + path, {
      cache: 'no-store', signal: AbortSignal.timeout(30000), ...options,
      headers: { Authorization: `Bearer ${key}`, ...options.headers },
    });
  } catch {
    throw new Error("Can't reach GitHub. Check your connection.");
  }
  if (res.ok) return res;
  const busy = res.status === 429 || res.headers.has('retry-after') || res.headers.get('x-ratelimit-remaining') === '0';
  const message = busy ? 'GitHub is asking us to slow down. Try again in a few minutes.' : {
    401: 'GitHub does not accept this key. It may be mistyped, expired or cancelled.',
    403: 'This key can read your notes but not change them. It needs "Contents: read and write".',
    404: `GitHub can't find this in ${repo}, or the key does not cover it.`,
  }[res.status] || `GitHub answered with error ${res.status}. Try again later.`;
  throw Object.assign(new Error(message), { status: res.status });
}

const contents = path => `/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;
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

// Every note in one request.
export async function load() {
  const [owner, name] = repo.split('/');
  const res = await call('/graphql', { method: 'POST', body: JSON.stringify({ query: LOAD, variables: { owner, name } }) });
  const { data, errors } = await res.json();
  if (errors || !data.repository) throw new Error(`GitHub can't open ${repo}. Check the name, and that the key covers this repository. (${errors?.[0]?.message})`);
  const entries = data.repository.object?.entries ?? [];
  return {
    isPrivate: data.repository.isPrivate,
    notes: entries.filter(e => e.name.endsWith('.md') && e.object?.text != null)
      .map(e => ({ slug: e.name.slice(0, -3), text: e.object.text, sha: e.object.oid, cut: e.object.isTruncated })),
  };
}

async function read(slug) {
  try {
    const { content, sha } = await (await call(contents(`notes/${slug}.md`))).json();
    return { text: decode(content), sha };
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

// `sha` is the version the edit started from; leave it out for a new note. GitHub refuses the save if that
// version is no longer the newest, so nothing is overwritten unseen: this throws { clash: true, theirs }.
export async function save(slug, text, sha) {
  for (let attempt = 1; ; attempt++) {
    try {
      const body = JSON.stringify({ message: `${sha ? 'Update' : 'Add'} ${slug}`, content: encode(text), sha });
      return (await (await call(contents(`notes/${slug}.md`), { method: 'PUT', body })).json()).content.sha;
    } catch (e) {
      if (e.status !== 409 && e.status !== 422) throw e;
      const theirs = await read(slug);
      if (theirs?.text === text) return theirs.sha; // an earlier try did arrive, only the answer got lost
      if (theirs?.sha !== sha) throw Object.assign(new Error('Changed on another device.'), { clash: true, theirs });
      if (attempt === 3) throw e; // same version, so another file was being saved at that moment
    }
  }
}

export async function file(path) {
  return (await call(contents(path), { headers: { Accept: 'application/vnd.github.raw+json' } })).arrayBuffer();
}
