// The helpers the pane modules share: cell measuring and fitting, durations, the token count, and the
// press helpers. One module, so each has one definition.
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'
import type { BarLine } from './bar.tsx'

// The running cairn's version, read once from its plugin.json.
const pluginVer = atom({ plugin: 'cairn', key: 'pluginVersion' } as const, null as string | null)

/** The version already read, for a render (which can't write state); undefined before the first read. */
export async function shownVersion($: EngineInterface): Promise<string | undefined> {
  return (await read($, pluginVer)) ?? undefined
}

/** The version in `<plugin root>/.claude-plugin/plugin.json`, read once and cached; undefined when it can't be read. Not for a render. */
export async function pluginVersion($: EngineInterface): Promise<string | undefined> {
  const held = await read($, pluginVer)
  if (held !== null) return held
  try {
    const v = (JSON.parse(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`)) as { version?: unknown }).version
    if (typeof v !== 'string' || clean(v) === '') return undefined
    await update($, pluginVer, () => clean(v))
    return clean(v)
  } catch {
    return undefined
  }
}

// ESC sequences (CSI, OSC, any other two-byte one), then C0/C1 controls, then bidi overrides and isolates and
// the left/right marks. ASCII escapes only: a literal invisible character in source hides what it does.
const ESCAPES = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[\s\S]?/g
const INVISIBLES = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u200e\u200f]/g

/** Outside text made safe to draw: no control characters, escape sequences or bidi overrides/isolates (FR-07). */
export function clean(text: string): string {
  return text.replace(ESCAPES, '').replace(INVISIBLES, '')
}

/** East Asian wide and fullwidth characters: two cells each. */
const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]/u

/** Terminal cells a text takes: an emoji shown as one or a wide character takes 2, a joiner or variation selector none. */
export function cells(text: string): number {
  let n = 0
  for (const ch of text) {
    if (/[\u200d\ufe00-\ufe0f]|\p{Mn}/u.test(ch)) continue
    n += /\p{Emoji_Presentation}/u.test(ch) || WIDE.test(ch) ? 2 : 1
  }
  return n
}

/** Terminal cells a line of runs takes. */
export const lineCells = (line: BarLine) => line.reduce((n, seg) => n + cells(seg.text), 0)

/** The first of the candidates that fits `columns`; the last one when none does. */
export function firstFit(candidates: BarLine[], columns: number): BarLine {
  return candidates.find(c => lineCells(c) <= columns) ?? candidates[candidates.length - 1]!
}

/** Cut to `columns` cells, with an ellipsis, then padded with spaces to exactly `columns`. */
export function fit(text: string, columns: number): string {
  const isCut = cells(text) > columns
  let out = ''
  for (const ch of text) {
    if (cells(out + ch) > columns - (isCut ? 1 : 0)) break
    out += ch
  }
  if (isCut) out += '…'
  return out + ' '.repeat(Math.max(0, columns - cells(out)))
}

/** The first of the texts that fits `columns`; the last one when none does. */
export const fitting = (columns: number, texts: string[]) => texts.find(x => cells(x) <= columns) ?? (texts.at(-1) as string)

/** 6m 12s, 45s, 1h 05m; coarse drops the seconds under an hour (12m). */
export function fmtDuration(ms: number, isCoarse = false): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`
  if (isCoarse) return `${Math.max(1, Math.round(total / 60))}m`
  return m > 0 ? `${m}m ${total % 60}s` : `${total}s`
}

/** The clock a card's timer shows: 9:52, and 1:02:03 from one hour. */
export function fmtClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const mm = Math.floor((total % 3600) / 60)
  const ss = String(total % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`
}

/** 850 tokens, 41k tokens: the one token count the mod shows in full. */
export const tokenCount = (n: number) => `${n >= 1000 ? `${Math.round(n / 1000)}k` : n} tokens`

export function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** A press's work; a failure is a toast, never a throw (NFR-07). */
export function act($: EngineInterface, work: () => Promise<unknown>): void {
  void work().catch(err => $.ui.toast(`cairn: ${message(err)}`))
}

/** Puts an agent's conversation in the main view, or the main one for no id; a refusal is a toast. */
export async function viewPress($: EngineInterface, agentId?: string): Promise<void> {
  const shown = await $.ui.view(agentId === undefined ? {} : { agentId })
  if (shown.deny === undefined) return
  $.ui.toast(agentId === undefined ? `cairn: ${shown.deny}` : `cairn: that agent's transcript isn't available (${shown.deny})`)
}
