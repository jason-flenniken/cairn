import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { git, gitOk } from '../git.ts';
import type { Ctx } from '../locate.ts';
import type { Opts, Result } from '../shared.ts';
import { readText, Refusal } from '../util.ts';

/** The files a harness loads for every agent, in the order the block is looked for. */
export const CONTEXT_FILES = ['CLAUDE.md', 'AGENTS.md'];

/**
 * The project context block: a short, verified list of what the code cannot say (command caveats, conventions that
 * differ from the defaults, known pitfalls), kept between two markers so the rest of the file stays the user's own.
 * The opening marker carries the commit and date it was last verified against.
 */
const BLOCK = /<!--\s*cairn:context\s+([0-9a-f]{7,40})\s+(\d{4}-\d{2}-\d{2})\s*-->([\s\S]*?)<!--\s*\/cairn:context\s*-->/;
export const openLine = (sha: string, date: string) => `<!-- cairn:context ${sha} ${date} -->`;
export const CLOSE_LINE = '<!-- /cairn:context -->';

export interface ContextBlock {
  file: string;
  sha: string;
  date: string;
  body: string;
  lines: number;
}

export function readBlock(top: string): ContextBlock | undefined {
  for (const file of CONTEXT_FILES) {
    const m = readText(join(top, file))?.match(BLOCK);
    if (m) return { file, sha: m[1], date: m[2], body: m[3].trim(), lines: m[3].trim().split('\n').filter((l) => l.trim()).length };
  }
  return undefined;
}

/** Paths the block names in backticks (`src/x.ts`, `src/x.ts:40`): what it rests on. Globs and commands are left out. */
export function namedPaths(body: string): string[] {
  const out = new Set<string>();
  for (const m of body.matchAll(/`([^`\s]+)`/g)) {
    const p = m[1].replace(/:\d+(?:-\d+)?$/, '');
    if (p.includes('/') && !/[*?<>$|=]/.test(p) && !p.startsWith('/') && !p.includes('://')) out.add(p.replace(/\/$/, ''));
  }
  return [...out];
}

export interface ContextStatus {
  config: boolean;
  reviewRules: boolean;
  block: (Omit<ContextBlock, 'body'> & { behind: number | null; gone: string[] }) | null;
  /** The file a new block goes in: the one the repo already has, CLAUDE.md first. */
  target: string;
  stampLine: string;
}

export function contextStatus(top: string): ContextStatus {
  const b = readBlock(top);
  const head = git(['rev-parse', '--short', 'HEAD'], top);
  const known = !!b && gitOk(['merge-base', '--is-ancestor', b.sha, 'HEAD'], top);
  return {
    config: ['.cairn/config.json', '.sdlc/config.json'].some((f) => existsSync(join(top, f))),
    reviewRules: existsSync(join(top, 'REVIEW.md')),
    block: b
      ? {
          file: b.file,
          sha: b.sha,
          date: b.date,
          lines: b.lines,
          behind: known ? Number(git(['rev-list', '--count', `${b.sha}..HEAD`], top)) : null,
          gone: namedPaths(b.body).filter((p) => !existsSync(join(top, p))),
        }
      : null,
    target: b?.file ?? CONTEXT_FILES.find((f) => existsSync(join(top, f))) ?? CONTEXT_FILES[0],
    stampLine: openLine(head, new Date().toLocaleDateString('en-CA')),
  };
}

/**
 * The session-start line, or '' when there is no block or everything it names is still there. Age alone says nothing:
 * a rule that works leaves no trace, so only a path that moved or is gone asks for a refresh. Never throws.
 */
export function contextLine(top: string): string {
  try {
    const b = contextStatus(top).block;
    if (!b?.gone.length) return '';
    const shown = b.gone.slice(0, 3).join(', ');
    return `cairn: the project context in ${b.file} names ${b.gone.length} path${b.gone.length === 1 ? '' : 's'} that moved or ${b.gone.length === 1 ? 'is' : 'are'} gone (${shown}${b.gone.length > 3 ? ', …' : ''}); /cairn:init refreshes it.`;
  } catch {
    return '';
  }
}

export function cmdContext(ctx: Ctx, _opts: Opts): Result {
  const st = contextStatus(ctx.top);
  const b = st.block;
  const lines = [
    st.config ? 'Config: present.' : 'Config: none yet (.cairn/config.json).',
    b
      ? `Project context: ${b.lines} line(s) in ${b.file}, verified ${b.date} against ${b.sha}${b.behind === null ? ' (a commit no longer in this history)' : `, ${b.behind} commit(s) ago`}.`
      : `Project context: none yet. It goes in ${st.target}.`,
    ...(b?.gone.length ? [`Paths it names that moved or are gone: ${b.gone.join(', ')}`] : []),
    st.reviewRules ? 'Review rules: REVIEW.md present.' : 'Review rules: no REVIEW.md yet.',
    `Stamp for a new or refreshed block: ${st.stampLine} … ${CLOSE_LINE}`,
  ];
  return { message: lines.join('\n'), data: st as unknown as Record<string, unknown> };
}

/** `cairn system` and docs/cairn/SYSTEM.md went in 0.39.0: a generated overview no agent read, behind as soon as it was written. */
export const systemRemoved = (): Refusal => new Refusal('cairn system was removed; the project context block replaces docs/cairn/SYSTEM.md', ['/cairn:init writes or refreshes it (cairn context shows where it stands)']);
