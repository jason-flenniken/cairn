import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hasDevStack, teardownDevStacks, teardownInBackground } from '../src/devstack.ts';

// A fake `plat` that records where it ran and with what, then exits with the given code.
function fakePlat(dir: string, code: number): string {
  const bin = join(dir, 'plat');
  writeFileSync(bin, `#!/bin/sh\necho "$PWD $*" > "${join(dir, 'called')}"\necho "boom" >&2\nexit ${code}\n`);
  chmodSync(bin, 0o755);
  return bin;
}

function worktree(withPlat: boolean): string {
  const wt = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-devstack-')));
  if (withPlat) mkdirSync(join(wt, '.plat'));
  return wt;
}

test('a worktree that never ran plat is left alone', () => {
  const tools = mkdtempSync(join(tmpdir(), 'cairn-tools-'));
  const bin = fakePlat(tools, 0);
  assert.deepEqual(teardownDevStacks(worktree(false), () => bin), []);
  assert.equal(existsSync(join(tools, 'called')), false);
});

test('a worktree with .plat runs plat dev --drop inside it', () => {
  const tools = mkdtempSync(join(tmpdir(), 'cairn-tools-'));
  const wt = worktree(true);
  assert.deepEqual(teardownDevStacks(wt, fakePlat.bind(null, tools, 0)), ["Stopped the task's local plat stack."]);
  assert.equal(readFileSync(join(tools, 'called'), 'utf8').trim(), `${wt} dev --drop --json`);
});

test('plat not installed: nothing to do, nothing reported', () => {
  assert.deepEqual(teardownDevStacks(worktree(true), () => '/nonexistent/plat'), []);
});

test('a failed drop is reported, not thrown', () => {
  const tools = mkdtempSync(join(tmpdir(), 'cairn-tools-'));
  const wt = worktree(true);
  const [line] = teardownDevStacks(wt, () => fakePlat(tools, 1));
  assert.match(line, /^Could not stop the task's local plat stack .*: boom$/);
});

test('background teardown runs the follow-up commands without the caller waiting', async () => {
  const wt = worktree(true);
  const out = join(mkdtempSync(join(tmpdir(), 'cairn-after-')), 'done');
  assert.equal(hasDevStack(wt), true);
  assert.equal(hasDevStack(worktree(false)), false);
  const tools = mkdtempSync(join(tmpdir(), 'cairn-tools-'));
  teardownInBackground(wt, [['sh', '-c', `echo "it's done" > '${out}'`]], fakePlat.bind(null, tools, 1));
  for (let i = 0; i < 100 && !existsSync(out); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(readFileSync(out, 'utf8').trim(), "it's done");
  assert.equal(readFileSync(join(tools, 'called'), 'utf8').trim(), `${wt} dev --drop --json`, 'the stack was stopped first, and a failed stop did not block the rest');
});
