// What the person types, before it reaches the chat: a message that only says "approve" records the approval, and one
// after a long idle starts a fresh conversation first. One hook for both: the engine allows one unmatched
// prompt.submit hook per module.
import type { On } from 'claude-code'
import { approveTyped } from './approve.ts'
import { coldCheck, freshStart, isPersons, isRestarting } from './coldwake.ts'

export function install(on: On): void {
  on('prompt.submit', async ($, e, next) => {
    if (e.command !== undefined || e.isMeta === true || (e.origin !== undefined && !isPersons(e.origin)) || isRestarting()) return next(e)
    // Only a message known to be the person's own approves: one with no origin is not proof of that.
    if (isPersons(e.origin)) await approveTyped($, e.text).catch(() => undefined)
    // After a long idle the message is dropped here, and sent again after the fresh start.
    const cold = await coldCheck($).catch(() => undefined)
    if (cold === undefined) return next(e)
    freshStart($, cold, e.text)
    return { drop: 'cairn: starting a fresh conversation from the plan; your message goes in right after.' }
  })
}
