// A plan's work, drawn one way wherever it runs: the main session, the tasks, the agents. The Now tab feeds it what this
// session does; a plan opened from the Plans tab feeds it what was read of its own session (lane.tsx). Nothing here
// reads either, so the two cannot come to differ.
import type { EngineInterface } from 'claude-code'
import type { AgentCard, CairnPlanRow, CairnPlanState } from '../../types/index.d.ts'
import { LINGER_MS } from './activity.ts'
import { agentCard, mainCard, mainLine, orderCards, type CardContext, type Main } from './cards.tsx'
import { list, tasksOf, type Ui } from './header.tsx'
import { looseAgents, showsTasks, taskList, type TaskView } from './tasks.tsx'
import { clean } from './util.ts'

const DRIFT_SHOWN = 5

/** The tasks with their agents, and the main session: null while idle, absent when there is none to speak of. */
export type PlanWork = TaskView & { main?: Main; idleSince?: number }

/** The agents worth a card: those at work, and those that ended moments ago. */
export const shownCards = (agents: readonly AgentCard[], nowMs: number) =>
  agents.filter(c => c.status === 'working' || nowMs - (c.endedAt ?? 0) < LINGER_MS[c.status])

/** A dim line while Linear updates wait to be sent; nothing when none do. */
function linearDueLine(ui: Ui, row: CairnPlanRow) {
  const n = Number(row.linearDue)
  if (!Number.isFinite(n) || n < 1) return false
  const { Text } = ui
  return <Text key="linear:due" dimColor wrap="truncate-end">{`↑ ${Math.floor(n)} Linear update${n === 1 ? '' : 's'} waiting to be sent`}</Text>
}

type Drift = { path?: string; acked?: unknown }
const openDrift = (s: CairnPlanState) => list<Drift>(s.drift).filter(d => !d.acked)

/**
 * The plan under its header. While tasks are the work they are what shows, the main session on one line and a card only
 * for an agent with no task of its own. Otherwise the main session and the agents are the cards, and the tasks follow.
 */
export function planBody($: EngineInterface, cx: CardContext, w: PlanWork) {
  const { Box, Text } = cx.ui
  const cards = shownCards(w.agents ?? [], cx.nowMs)
  const isTasks = showsTasks(w.row)
  const loose = (isTasks ? orderCards(looseAgents(cards, tasksOf(w.row.state))) : orderCards(cards)).map(c => agentCard($, cx, c))
  const tasks = taskList($, cx, w)
  const main = w.main === undefined ? false : isTasks ? mainLine($, cx, w.main, w.idleSince) : mainCard($, cx, w.main, cards, w.idleSince)
  const drift = openDrift(w.row.state)
  return [
    main,
    ...(isTasks ? [...tasks, ...loose] : [...loose, ...tasks]),
    linearDueLine(cx.ui, w.row),
    drift.length > 0 && (
      <Box key="drift:box" flexDirection="column">
        <Text key="drift" color="yellow">{`${drift.length} out-of-scope edit${drift.length === 1 ? '' : 's'}:`}</Text>
        {drift.slice(0, DRIFT_SHOWN).map((d, i) => <Text key={`drift:${i}`} dimColor wrap="truncate-end">{`  ${clean(d.path ?? '?')}`}</Text>)}
      </Box>
    ),
  ]
}
