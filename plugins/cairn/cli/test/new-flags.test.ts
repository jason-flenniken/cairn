import './no-auto-gc.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { run } from '../src/main.ts';
import { Refusal } from '../src/util.ts';

const repos: string[] = [];
after(() => repos.forEach((r) => rmSync(r, { recursive: true, force: true })));

function makeRepo(config?: object): string {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-newflags-')));
  repos.push(repo);
  const g = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@t');
  g('config', 'user.name', 't');
  writeFileSync(join(repo, 'README.md'), 'hi\n');
  if (config) {
    mkdirSync(join(repo, '.cairn'), { recursive: true });
    writeFileSync(join(repo, '.cairn/config.json'), JSON.stringify(config));
  }
  g('add', '-A');
  g('commit', '-q', '-m', 'init');
  return repo;
}

const refusal = (re: RegExp) => (e: unknown) => e instanceof Refusal && re.test(e.message);
const branches = (repo: string) => execFileSync('git', ['branch', '--list'], { cwd: repo, encoding: 'utf8' });

test('a feature plan without --level is refused, and nothing is created', () => {
  const repo = makeRepo();
  assert.throws(() => run(['new', 'a', '--title', 'A', '--no-proofs'], repo), refusal(/--level/));
  assert.doesNotMatch(branches(repo), /feature\/a/);
});

test('without a proofs flag, the level decides: Polished proves its end state, MVP and Standard do not', () => {
  const repo = makeRepo();
  for (const [slug, level, on] of [['b1', 'mvp', false], ['b2', 'standard', false], ['b3', 'polished', true]] as const) {
    const r = run(['new', slug, '--title', slug, '--level', level], repo);
    assert.equal(r.data!.proofs, on, level);
    assert.match(r.message, on ? /Proofs: on/ : /Proofs: off \(only Polished/);
  }
});

test('the refusal names the level question and the rerun', () => {
  const repo = makeRepo();
  try {
    run(['new', 'c', '--title', 'C'], repo);
    assert.fail('expected a refusal');
  } catch (e) {
    assert.ok(e instanceof Refusal);
    assert.match(e.message, /--level/);
    assert.doesNotMatch(e.message, /--proofs/);
    const text = JSON.stringify(e);
    assert.match(text, /the level question/);
    assert.match(text, /cairn new c again/);
  }
});

test('config defaults do not answer for the user', () => {
  const repo = makeRepo({ defaultLevel: 'polished', proofs: 'on' });
  assert.throws(() => run(['new', 'd', '--title', 'D'], repo), refusal(/--level/));
});

test('both flags given: the plan starts with exactly those answers', () => {
  const repo = makeRepo({ defaultLevel: 'polished', proofs: 'on' });
  const r = run(['new', 'e', '--title', 'E', '--level', 'mvp', '--no-proofs'], repo);
  assert.equal(r.data!.level, 'mvp');
  assert.equal(r.data!.proofs, false);
  const p = run(['new', 'f', '--title', 'F', '--level', 'polished', '--proofs'], repo);
  assert.equal(p.data!.level, 'polished');
  assert.equal(p.data!.proofs, true);
});

test('an invalid level and both proofs flags are still refused', () => {
  const repo = makeRepo();
  assert.throws(() => run(['new', 'g', '--level', 'fast', '--no-proofs'], repo), refusal(/not a level/));
  assert.throws(() => run(['new', 'h', '--level', 'mvp', '--proofs', '--no-proofs'], repo), /not both/);
});

test('a fix plan needs neither flag', () => {
  const repo = makeRepo();
  const r = run(['new', 'crash', '--track', 'fix', '--title', 'Crash'], repo);
  assert.equal(r.data!.level, null);
  assert.equal(r.data!.proofs, null);
});

test('a pass over notes: Standard rules, starts at the PRD, keeps the notes; --notes - reads stdin', () => {
  const repo = makeRepo();
  writeFileSync(join(repo, 'my-notes.md'), '- Save button does nothing on Safari\n- Move filters above the list\n');
  const r = run(['new', 'pass-1', '--title', 'Pass 1', '--notes', 'my-notes.md'], repo);
  assert.equal(r.data!.level, 'standard');
  assert.equal(r.data!.proofs, false);
  const wt = r.data!.worktree as string;
  const dir = r.data!.dir as string;
  assert.match(readFileSync(join(dir, 'notes.md'), 'utf8'), /Save button does nothing/);
  const s = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
  assert.equal(s.stage, 'prd');
  assert.equal(s.source, 'notes');
  assert.match(readFileSync(join(dir, 'decisions.md'), 'utf8'), /Source: the user's notes in notes\.md/);
  assert.ok(wt);
  const p = run(['new', 'pass-2', '--title', 'Pass 2', '--notes', '-'], repo, '- Typo on the settings page\n');
  assert.match(readFileSync(join(p.data!.dir as string, 'notes.md'), 'utf8'), /Typo on the settings page/);
});

test('a pass refuses another level, a fix track, and empty notes', () => {
  const repo = makeRepo();
  writeFileSync(join(repo, 'n.md'), '- one note\n');
  assert.throws(() => run(['new', 'p1', '--notes', 'n.md', '--level', 'polished'], repo), refusal(/Standard rules/));
  assert.throws(() => run(['new', 'p2', '--notes', 'n.md', '--track', 'fix'], repo), refusal(/feature plan/));
  assert.throws(() => run(['new', 'p3', '--notes', '-'], repo, '  \n'), /needs the notes piped in/);
  assert.throws(() => run(['new', 'p4', '--notes', 'missing.md'], repo), /cannot read the notes/);
});
