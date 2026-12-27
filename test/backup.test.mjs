// Runs the real backup script against a repository in a temporary folder. Windows only.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../backup.ps1', import.meta.url));
// the warning window is replaced by a line of text
const NO_WINDOW = "function New-Object { [pscustomobject]@{} | Add-Member ScriptMethod Popup { [Console]::Out.WriteLine('WARNING ' + $args[0]) } -PassThru }";

test('the backup copies everything, never throws anything away, and warns after 3 days', { skip: process.platform !== 'win32' }, t => {
  const place = mkdtempSync(join(tmpdir(), 'notes backup ')); t.after(() => rmSync(place, { recursive: true, force: true }));
  const github = join(place, 'github'), folder = join(place, 'my notes'), good = join(folder, '.git', 'last-good-backup');
  const git = (...args) => execFileSync('git', ['-C', github, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8', stdio: 'pipe' });
  const write = (path, data) => { writeFileSync(join(github, path), data); git('add', '-A'); git('commit', '-qm', path); };
  const backup = (where = folder) => {
    const { status, stdout, stderr } = spawnSync('powershell', ['-NoProfile', '-Command', `${NO_WINDOW}; & '${SCRIPT}' -Folder '${where}' -Tries 1; exit $LASTEXITCODE`], { encoding: 'utf8' });
    assert.equal(stderr, ''); return { status, says: stdout.trim() };
  };
  const daysAgo = days => writeFileSync(good, new Date(Date.now() - days * 864e5).toISOString());

  mkdirSync(join(github, 'notes'), { recursive: true }); mkdirSync(join(github, 'files')); git('init', '-q');
  write('notes/first.md', 'First\n');
  execFileSync('git', ['clone', '-q', '-c', 'core.autocrlf=false', github, folder]);
  const pdf = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 256));
  write('files/صورة.pdf', pdf); write('notes/second.md', 'Second\n');
  assert.deepEqual(backup(), { status: 0, says: '' });
  assert.ok(readFileSync(join(folder, 'files/صورة.pdf')).equals(pdf)); assert.equal(readFileSync(join(folder, 'notes/second.md'), 'utf8'), 'Second\n');
  assert.deepEqual(backup(), { status: 0, says: '' }); // nothing new is fine too

  git('rm', '-q', 'notes/first.md'); git('commit', '-qm', 'Delete first'); // deleted in the app: gone here, but not lost
  assert.equal(backup().status, 0); assert.ok(!existsSync(join(folder, 'notes/first.md')));
  const inCopy = (...args) => execFileSync('git', ['-C', folder, ...args], { encoding: 'utf8' });
  const [version] = inCopy('log', '--diff-filter=D', '--name-only', '--oneline', '--', 'notes').split(' ');
  assert.equal(inCopy('show', `${version}~1:notes/first.md`), 'First\n');

  rmSync(join(folder, 'notes/second.md')); // by hand
  assert.deepEqual(backup(), { status: 1, says: '' }); daysAgo(2.9); assert.deepEqual(backup(), { status: 1, says: '' });
  daysAgo(3.1); const warned = backup();
  assert.equal(warned.status, 1); assert.match(warned.says, /^WARNING Your notes are not being backed up\. The last good copy is from \d+ \w+ \d{4}\.[^]*notes\/second\.md/);
  inCopy('checkout', '--', '.'); assert.deepEqual(backup(), { status: 0, says: '' });
  assert.ok(Date.now() - new Date(readFileSync(good, 'utf8').trim()) < 60_000);

  git('reset', '-q', '--hard', 'HEAD~2'); write('notes/new.md', 'Written over the old history\n');
  daysAgo(4); assert.match(backup().says, /do not follow from this copy/);
  assert.equal(readFileSync(join(folder, 'notes/second.md'), 'utf8'), 'Second\n'); assert.ok(!existsSync(join(folder, 'notes/new.md')));

  rmSync(github, { recursive: true, force: true }); assert.match(backup().says, /GitHub could not be reached/);
  assert.match(backup(join(place, 'gone')).says, /It has never worked[^]*is missing/);
});
