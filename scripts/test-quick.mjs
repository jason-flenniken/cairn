#!/usr/bin/env node
// The quick check cairn runs when a task merges (`testQuick`): the typecheck, plus only the tests a task's changed
// files point at. The full suite still runs at each phase end and in Check.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const TESTS = 'plugins/cairn/cli/test';
const changed = (process.env.CAIRN_CHANGED_FILES ?? '').split(/\s+/).filter(Boolean);
const run = (cmd, args, env) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', env: { ...process.env, ...env } });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

run('npm', ['run', '--silent', 'typecheck']);

const all = existsSync(TESTS) ? readdirSync(TESTS).filter((f) => f.endsWith('.test.ts')) : [];
const pick = new Set();
for (const f of changed) {
  // A changed test file runs itself.
  if (f.startsWith(`${TESTS}/`) && f.endsWith('.test.ts') && existsSync(f)) pick.add(basename(f));
  // A changed source file runs the tests named after it (phase.ts -> phase*.test.ts).
  if (f.startsWith('plugins/cairn/cli/src/') && f.endsWith('.ts')) {
    const stem = basename(f, '.ts');
    for (const t of all) if (t === `${stem}.test.ts` || t.startsWith(`${stem}-`) || t.startsWith(`${stem}.`)) pick.add(t);
  }
  // Changed procedures, skills, agents, templates or references run the tests that read the markdown.
  if (/^plugins\/cairn\/(procedures|skills|agents|templates|references)\//.test(f) || f === 'README.md')
    for (const t of all) if (t.endsWith('-doc.test.ts') || t.endsWith('-docs.test.ts') || ['procedures.test.ts', 'skills.test.ts', 'templates.test.ts'].includes(t)) pick.add(t);
}
if (pick.size) run('node', ['--test', ...[...pick].sort().map((t) => `${TESTS}/${t}`)], { CAIRN_HOST: 'local', CAIRN_HOME: mkdtempSync(join(tmpdir(), 'cairn-home-')), CLAUDE_CODE_SESSION_ID: '' });
if (changed.some((f) => /^plugins\/cairn\/(hooks|types|\.claude-plugin)\//.test(f))) run('npm', ['run', '--silent', 'test:mod']);
console.log(`quick: typecheck, ${pick.size} CLI test file(s)`);
