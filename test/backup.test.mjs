// Runs the real backup script against repositories in temporary folders. Windows only.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../backup.ps1', import.meta.url));
const README = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
// the warning window is replaced by a line of text
const NO_WINDOW = "function New-Object { [pscustomobject]@{} | Add-Member ScriptMethod Popup { [Console]::Out.WriteLine('WARNING ' + $args[0]) } -PassThru }";
const PDF = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 256));

function start(t) { // a repository with a first note, and its copy
  const place = mkdtempSync(join(tmpdir(), 'notes backup ')); t.after(() => rmSync(place, { recursive: true, force: true }));
  const github = join(place, 'github'), folder = join(place, 'my notes');
  const inCopy = (...args) => execFileSync('git', ['-C', folder, ...args], { encoding: 'utf8', stdio: 'pipe' });
  const git = (...args) => execFileSync('git', ['-C', github, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8', stdio: 'pipe' });
  const write = (path, data) => { writeFileSync(join(github, path), data); git('add', '-A'); git('commit', '-qm', path); };
  const powershell = command => new Promise(done => execFile('powershell', ['-NoProfile', '-Command', command], { encoding: 'utf8' }, (e, stdout, stderr) => done({ status: e?.code ?? 0, says: stdout.trim(), stderr })));
  const backup = async (before = '', where = folder) => {
    const { stderr, ...rest } = await powershell(`${NO_WINDOW}; ${before}; & '${SCRIPT}' -Folder '${where}' -Tries 1; exit $LASTEXITCODE`);
    assert.equal(stderr, ''); return rest;
  };
  const good = join(folder, '.git', 'last-good-backup'), copying = join(folder, '.git', 'copy-in-progress');
  const lastGood = (daysAgo, ...time) => { const date = new Date(); date.setDate(date.getDate() - daysAgo); date.setHours(...time); writeFileSync(good, date.toISOString()); };
  const read = path => readFileSync(join(folder, path), 'utf8'), has = path => existsSync(join(folder, path));
  mkdirSync(join(github, 'notes'), { recursive: true }); mkdirSync(join(github, 'files')); git('init', '-q');
  write('notes/first.md', 'The mean μ, café.\n');
  execFileSync('git', ['clone', '-q', '-c', 'core.autocrlf=false', github, folder]);
  return { place, github, folder, git, inCopy, write, powershell, backup, good, copying, lastGood, read, has };
}
const FINE = { status: 0, says: '' }, QUIET = { status: 1, says: '' };

describe('backup', { concurrency: 4, skip: process.platform !== 'win32' }, () => {
  test('everything is copied, and a deleted note can be brought back the way the README says', async t => {
    const { place, folder, git, write, powershell, backup, read, has, inCopy } = start(t);
    write('files/صورة.pdf', PDF); write('notes/second.md', 'Second\n');
    assert.deepEqual(await backup(), FINE);
    assert.ok(readFileSync(join(folder, 'files/صورة.pdf')).equals(PDF)); assert.equal(read('notes/second.md'), 'Second\n');
    assert.deepEqual(await backup(), FINE); // nothing new is fine too
    git('rm', '-q', 'notes/first.md'); git('commit', '-qm', 'Delete first');
    assert.deepEqual(await backup(), FINE); assert.ok(!has('notes/first.md'));

    const [, list] = /`(git [^`]*--diff-filter=D[^`]*)`/.exec(README), [, bring] = /`(git [^`]*VERSION~1[^`]*)`/.exec(README);
    const { says } = await powershell(`cd '${folder}'; ${list}`); assert.match(says, /^\w+ Delete first\s+notes\/first\.md$/);
    mkdirSync(join(place, 'Downloads'));
    await powershell(`cd '${folder}'; Set-Variable HOME '${place}' -Force; ${bring.replace('VERSION', says.split(' ')[0]).replace('NAME', 'first')}`);
    assert.equal(readFileSync(join(place, 'Downloads/notes/first.md'), 'utf8'), 'The mean μ, café.\n');
    assert.equal(inCopy('status', '--porcelain'), ''); // and the copy itself is as it was
  });

  test('it warns on the third day, or at once when the date is missing or damaged', async t => {
    const { github, place, backup, good, lastGood } = start(t);
    assert.deepEqual(await backup(), FINE);
    rmSync(github, { recursive: true, force: true });
    assert.deepEqual(await backup(), QUIET);
    lastGood(2, 0, 1); assert.deepEqual(await backup(), QUIET);
    lastGood(3, 23, 59); const warned = await backup(); // less than 72 hours, but the third day
    assert.equal(warned.status, 1); assert.match(warned.says, /^WARNING Your notes are not being backed up\. The last good copy is from \d+ \w+ \d{4}\.\s+GitHub could not be reached/);
    writeFileSync(good, Buffer.alloc(30)); assert.match((await backup()).says, /no record of a good copy/);
    lastGood(-400, 0, 0); assert.match((await backup()).says, /no record of a good copy/); // the PC's clock was wrong once
    assert.match((await backup('', join(place, 'gone'))).says, /no record of a good copy[^]*is missing/);
  });

  test('without Git it does not claim a good copy', async t => {
    const { write, backup, good, has } = start(t);
    write('notes/second.md', 'Second\n');
    const { status, says } = await backup("$env:PATH = 'C:\\Windows\\System32'");
    assert.equal(status, 1); assert.match(says, /cannot find Git/); assert.ok(!existsSync(good) && !has('notes/second.md'));
  });

  test('changes made by hand are reported and left alone, and a rewritten history is refused', async t => {
    const { folder, git, write, backup, lastGood, inCopy, read, has } = start(t);
    write('files/صورة.pdf', PDF); assert.deepEqual(await backup(), FINE);
    writeFileSync(join(folder, 'notes/first.md'), 'Mine\n'); rmSync(join(folder, 'files/صورة.pdf')); write('notes/second.md', 'Second\n');
    lastGood(4, 0, 0); assert.match((await backup()).says, /changed or deleted by hand[^]*files\/صورة\.pdf[^]*notes\/first\.md/);
    assert.equal(read('notes/first.md'), 'Mine\n');
    inCopy('restore', '.'); assert.deepEqual(await backup(), FINE); assert.equal(read('notes/second.md'), 'Second\n');
    git('reset', '-q', '--hard', 'HEAD~1'); write('notes/new.md', 'Written over the old history\n');
    lastGood(4, 0, 0); assert.match((await backup()).says, /history on GitHub was rewritten/);
    assert.equal(read('notes/second.md'), 'Second\n'); assert.ok(!has('notes/new.md'));
  });

  test('a copy that was cut off is finished by the next one', async t => {
    const { folder, write, backup, copying, inCopy, read, has } = start(t);
    write('notes/a.md', 'A\n'); write('notes/first.md', 'Newer\n'); writeFileSync(join(folder, 'my own list.txt'), 'Mine');
    const held = `$held = [IO.File]::Open('${join(folder, 'notes/first.md')}', 'Open', 'Read', `; // open in another program
    assert.match((await backup(`${held}'None')`)).says, /open in another program/); assert.ok(!existsSync(copying) && !has('notes/a.md'));
    assert.match((await backup(`${held}'Read')`)).says, /could not be finished/); assert.ok(existsSync(copying));
    assert.deepEqual(await backup(), FINE);
    assert.equal(read('notes/first.md'), 'Newer\n'); assert.equal(read('notes/a.md'), 'A\n'); assert.ok(!existsSync(copying));

    write('notes/b.md', 'B, the whole text\n'); write('notes/first.md', 'Newest\n'); // now as if the power went off halfway
    writeFileSync(copying, ''); writeFileSync(join(folder, 'notes/b.md'), 'B, the wh'); writeFileSync(join(folder, '.git/index.lock'), '');
    assert.equal((await backup()).status, 1); // the lock is new, so another Git may be at work
    utimesSync(join(folder, '.git/index.lock'), new Date(0), new Date(0));
    assert.deepEqual(await backup(), FINE);
    assert.equal(read('notes/b.md'), 'B, the whole text\n'); assert.equal(read('notes/first.md'), 'Newest\n');
    assert.ok(has('my own list.txt')); assert.match(inCopy('stash', 'list'), /stash@\{0\}/);
    assert.match(inCopy('show', 'stash@{0}:notes/b.md'), /^B, the wh$/); // what was in the way is kept
  });
});
