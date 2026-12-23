import { join } from 'node:path';
import type { Config, SlowStep, State } from './types.ts';
import { CAIRN_DIR, LEGACY_CAIRN_DIR } from './paths.ts';
import { CliError, readText } from './util.ts';

export const CONFIG_REL = `${CAIRN_DIR}/config.json`;
export const LEGACY_CONFIG_REL = `${LEGACY_CAIRN_DIR}/config.json`;

const DEFAULTS: Config = { maxParallel: 3, autoCommit: true };

/** Warning when a root holds both config files; undefined otherwise. */
export function configWarning(root: string): string | undefined {
  if (readText(join(root, CONFIG_REL)) === undefined || readText(join(root, LEGACY_CONFIG_REL)) === undefined) return undefined;
  return `both ${CONFIG_REL} and ${LEGACY_CONFIG_REL} exist; ${CONFIG_REL} is used. Delete ${LEGACY_CONFIG_REL}.`;
}

/**
 * Config from the first of the given roots that has one (plan worktree, then main); `.cairn` before legacy `.sdlc`
 * within a root. `base`, `linear.workspace` and `visual` say where the repo's work goes, not how a plan is built,
 * so a plan started before they were set takes them from the next root that has them.
 */
export function loadConfig(...roots: (string | undefined)[]): Config {
  let cfg: Config | undefined;
  for (const root of roots) {
    if (!root) continue;
    if (!cfg) {
      const own = readConfig(root);
      if (own) cfg = { ...DEFAULTS, ...own };
      continue;
    }
    let more: Partial<Config> | undefined;
    try {
      more = readConfig(root);
    } catch {
      // It only fills in what the first one leaves out: a broken one here stops nothing.
    }
    if (cfg.base === undefined && more?.base !== undefined) cfg.base = more.base;
    if (cfg.visual === undefined && more?.visual !== undefined) cfg.visual = more.visual;
    if (cfg.linear && typeof cfg.linear === 'object' && cfg.linear.workspace === undefined && more?.linear?.workspace !== undefined) cfg.linear = { ...cfg.linear, workspace: more.linear.workspace };
  }
  return cfg ?? { ...DEFAULTS };
}

function readConfig(root: string): Partial<Config> | undefined {
  for (const rel of [CONFIG_REL, LEGACY_CONFIG_REL]) {
    const raw = readText(join(root, rel));
    if (raw === undefined) continue;
    try {
      return JSON.parse(raw) as Partial<Config>;
    } catch (e) {
      throw new CliError(`${rel} is not valid JSON: ${(e as Error).message}`);
    }
  }
  return undefined;
}

export const worktreeRoot = (cfg: Config, mainRoot: string) =>
  cfg.worktreeRoot ? join(mainRoot, cfg.worktreeRoot) : join(mainRoot, '.claude', 'worktrees');

/** The slow suite's steps. A plain command is one step. */
export function slowSteps(cfg: Config): SlowStep[] {
  const { testSlow } = cfg;
  if (!testSlow) return [];
  if (typeof testSlow === 'string') return [{ name: 'slow tests', run: testSlow }];
  const text = (v: unknown) => typeof v === 'string' && !!v.trim();
  if (!Array.isArray(testSlow) || !testSlow.every((s) => s && text(s.name) && text(s.run))) throw new CliError(`testSlow in ${CONFIG_REL} must be a command, or a list of steps that each have a "name" and a "run"`);
  if (new Set(testSlow.map((s) => s.name)).size !== testSlow.length) throw new CliError(`testSlow in ${CONFIG_REL} has two steps with the same name`);
  return testSlow;
}

/** The slow suite as one line: what it is called, and how a changed one is told from the one that ran. */
export const slowCommand = (cfg: Config): string => slowSteps(cfg).map((s) => s.run).join('; ');

/** The commands cairn runs for a plan. A change to one mid-run is a choice about how to build: recorded, never asked. */
export const RUN_COMMANDS = ['setup', 'test', 'build', 'proofSetup', 'proofServer', 'testSlow', 'testSlowSetup'] as const;
export type Commands = Partial<Record<(typeof RUN_COMMANDS)[number], string>>;
export const runCommands = (cfg: Config): Commands => ({
  setup: cfg.setup,
  test: cfg.test,
  build: cfg.build,
  ...(cfg.proofSetup ? { proofSetup: cfg.proofSetup } : {}),
  ...(cfg.proofServer ? { proofServer: cfg.proofServer } : {}),
  ...(cfg.testSlow ? { testSlow: slowCommand(cfg) } : {}),
  ...(cfg.testSlowSetup ? { testSlowSetup: cfg.testSlowSetup } : {}),
});

/**
 * Keep the plan's record of its commands current. The first sight records them; a later difference is added to
 * `calls` as `name: old → new`, so the PR shows what the run changed. Every state write runs this.
 */
export function noteCommands(s: State, cfg: Config): void {
  const cur = runCommands(cfg);
  const was = s.approvedCommands;
  if (!s.approvals.prd && !s.repro) return;
  if (!was) {
    s.approvedCommands = cur;
    return;
  }
  const shown = (v: string | undefined) => (v ? `\`${v}\`` : '(none)');
  const changed = RUN_COMMANDS.filter((k) => was[k] !== cur[k]);
  if (!changed.length) return;
  const what = changed.map((k) => `${k}: ${shown(was[k])} → ${shown(cur[k])}`).join('; ');
  (s.calls ??= []).push({ at: new Date().toISOString(), event: 'commands', what: `the commands cairn runs changed: ${what}`, why: `edited in ${CONFIG_REL}` });
  s.log.push({ at: new Date().toISOString(), event: 'call: commands', detail: what });
  s.approvedCommands = cur;
}
