// What a tool call reads as on screen, and the brief an agent was started with. The CLI bundles this file too, so a
// plan's session read from its transcript says the same words as one the mod watches: it imports nothing.

// ESC sequences (CSI, OSC, any other two-byte one), then C0/C1 controls, then bidi overrides and isolates and
// the left/right marks. ASCII escapes only: a literal invisible character in source hides what it does.
const ESCAPES = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[\s\S]?/g
const INVISIBLES = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u200e\u200f]/g

/** Outside text made safe to draw: no control characters, escape sequences or bidi overrides/isolates (FR-07). */
export function clean(text: string): string {
  return text.replace(ESCAPES, '').replace(INVISIBLES, '')
}

/** A path's last two parts. */
export const last2 = (path: string) => path.split('/').filter(Boolean).slice(-2).join('/')

// Programs whose first bare word is a subcommand worth showing (`git commit`); for any other program that
// word is a value (`cd x`, `echo secret`) and is never shown.
const SUBCOMMANDS = new Set(['git', 'npm', 'pnpm', 'yarn', 'bun', 'npx', 'cargo', 'go', 'docker', 'kubectl', 'gh', 'cairn', 'make', 'brew', 'pip', 'pip3', 'systemctl'])
const RUNNERS = new Set(['npm', 'pnpm', 'yarn', 'bun'])
const PROGRAM = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/
const BARE_WORD = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

/**
 * What a Bash call shows: its program and, for a few programs, the subcommand, taken from the first command
 * only. Everything else (flags, values, paths, quoted text, URLs) is never shown, so a token can't reach the
 * screen. Empty when the command can't be read that safely.
 */
export function bashCall(command: string): string {
  const first = command.split(/\|\||&&|[|;&\r\n]/)[0] ?? ''
  const words = clean(first).split(/\s+/).filter(Boolean)
  while (words[0] !== undefined && (ASSIGNMENT.test(words[0]) || words[0] === 'sudo')) {
    // A quoted or escaped value may hold spaces, so the words after it can't be told apart from its text.
    if (/["'\\`$]/.test(words[0])) return ''
    words.shift()
  }
  const program = (words[0] ?? '').split('/').pop() ?? ''
  if (!PROGRAM.test(program)) return ''
  const sub = words[1]
  if (!SUBCOMMANDS.has(program) || sub === undefined || !BARE_WORD.test(sub)) return program
  const script = RUNNERS.has(program) && sub === 'run' && words[2] !== undefined && BARE_WORD.test(words[2]) ? ` ${words[2]}` : ''
  return `${program} ${sub}${script}`
}

/** The call an agent ends with to hand its report back: Claude Code's own plumbing, not work, so no card shows or counts it. */
export const HANDBACK = 'SubagentHandback'

/** The tool call as `Tool arg` for a card's third row: the argument by tool, cleaned; the name alone when it has none (FR-05, FR-06). */
export function toolCall(e: Record<string, unknown>): string {
  const tool = clean(String(e.tool))
  const text = (key: string) => (typeof e[key] === 'string' ? (e[key] as string) : '')
  let arg: string
  switch (tool) {
    case 'Edit':
    case 'Write':
    case 'MultiEdit':
    case 'NotebookEdit':
    case 'Read':
      arg = last2(clean(text('file_path') || text('notebook_path')))
      break
    case 'Grep':
    case 'Glob':
      arg = clean(text('pattern'))
      break
    case 'Agent':
    case 'Task':
      arg = clean(text('description'))
      break
    case 'Bash':
      arg = bashCall(text('command'))
      break
    default:
      arg = ''
  }
  return arg === '' ? tool : `${tool} ${arg}`
}

/** The file name of the brief an agent was started with, without `.md`: `<task id>-<role>` for a task's agent. */
export const briefOf = (prompt: unknown): string | undefined => (typeof prompt === 'string' ? /\/briefs\/([\w.-]+)\.md\b/.exec(prompt)?.[1] : undefined)
