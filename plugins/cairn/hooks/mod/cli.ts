// The one way the mod runs the CLI: <plugin root>/cli/bin/cairn by argv, never a shell.
import type { EngineInterface } from 'claude-code'
import type { CairnRun } from '../../types/index.d.ts'

export async function cairn(
  $: EngineInterface,
  args: string[],
  opts: { cwd?: string; env?: Record<string, string>; timeoutMs?: number } = {},
): Promise<CairnRun> {
  const { exitCode, stdout, stderr, isStdoutTruncated } = await $.process.run([`${$.plugin.root}/cli/bin/cairn`, ...args], opts)
  return { exitCode, stdout, stderr, json: parseJson(stdout), ...(isStdoutTruncated ? { isCut: true } : {}) }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
