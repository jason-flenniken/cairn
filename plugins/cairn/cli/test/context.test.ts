import './no-auto-gc.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { CLOSE_LINE, contextLine, contextStatus, namedPaths, openLine, readBlock } from '../src/commands/context.ts';
import { run } from '../src/main.ts';
import { Refusal } from '../src/util.ts';

const dirs: string[] = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function put(root: string, rel: string, text: string) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}

function commit(root: string, msg: string) {
  sh(root, 'add', '-A');
  sh(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg);
  return sh(root, 'rev-parse', '--short', 'HEAD');
}

function repo(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-context-')));
  dirs.push(root);
  sh(root, 'init', '-q', '-b', 'main');
  put(root, 'src/a.ts', 'a');
  put(root, 'scripts/seed.sh', 's');
  commit(root, 'initial');
  return root;
}

const block = (sha: string, body: string) => `# My project\n\nMy own notes.\n\n${openLine(sha, '2026-12-12')}\n## Project context\n${body}\n${CLOSE_LINE}\n`;

test('a repo cairn has not met: no config, no block, no review rules, and the block goes in CLAUDE.md', () => {
  const root = repo();
  const st = contextStatus(root);
  assert.deepEqual([st.config, st.reviewRules, st.block, st.target], [false, false, null, 'CLAUDE.md']);
  assert.match(st.stampLine, /^<!-- cairn:context [0-9a-f]{7,} \d{4}-\d{2}-\d{2} -->$/);
  assert.equal(contextLine(root), '');
  assert.match(run(['context'], root).message, /Project context: none yet\. It goes in CLAUDE\.md/);
});

test('a repo with only AGENTS.md gets its block there', () => {
  const root = repo();
  put(root, 'AGENTS.md', '# Agents\n');
  commit(root, 'agents');
  assert.equal(contextStatus(root).target, 'AGENTS.md');
});

test('the block is read with its stamp, and commits since are counted', () => {
  const root = repo();
  const sha = sh(root, 'rev-parse', '--short', 'HEAD');
  put(root, 'CLAUDE.md', block(sha, '- Seed before the tests (`scripts/seed.sh`)\n- Amounts are cents (`src/a.ts:1`)'));
  put(root, '.cairn/config.json', '{}');
  put(root, 'REVIEW.md', '# Reviewing\n');
  commit(root, 'context');
  const b = readBlock(root)!;
  assert.deepEqual([b.file, b.sha, b.date, b.lines], ['CLAUDE.md', sha, '2026-12-12', 3]);
  const st = contextStatus(root);
  assert.deepEqual([st.config, st.reviewRules, st.block?.behind, st.block?.gone], [true, true, 1, []]);
  assert.equal(contextLine(root), '', 'age alone asks for nothing');
});

test('a path the block names that is gone is reported, and session start says so', () => {
  const root = repo();
  const sha = sh(root, 'rev-parse', '--short', 'HEAD');
  put(root, 'CLAUDE.md', block(sha, '- Seed before the tests (`scripts/seed.sh`)\n- Amounts are cents (`src/a.ts:1`)'));
  commit(root, 'context');
  sh(root, 'mv', 'scripts/seed.sh', 'scripts/seed-db.sh');
  commit(root, 'rename');
  assert.deepEqual(contextStatus(root).block?.gone, ['scripts/seed.sh']);
  assert.match(contextLine(root), /names 1 path that moved or is gone \(scripts\/seed\.sh\); \/cairn:init refreshes it/);
  assert.match(run(['context'], root).message, /moved or are gone: scripts\/seed\.sh/);
});

test('namedPaths keeps file paths and leaves out commands, globs and urls', () => {
  assert.deepEqual(namedPaths('see `src/a.ts:12-14`, `npm test`, `src/**/*.ts`, `https://x.dev/a`, `docs/`, `$HOME/x`, `README.md`'), ['src/a.ts', 'docs']);
});

test('cairn system was removed and points at /cairn:init', () => {
  const root = repo();
  assert.throws(() => run(['system'], root), (e) => e instanceof Refusal && /was removed/.test(e.message) && e.fixes.some((f) => f.includes('/cairn:init')));
});
