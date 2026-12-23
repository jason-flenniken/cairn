export const STAGES = ['repro', 'discover', 'prd', 'plan', 'execute', 'verify', 'review', 'ship', 'learn', 'closed'] as const;
export type Stage = (typeof STAGES)[number];
export const STAGE_LABEL: Record<Stage, string> = {
  repro: 'Repro',
  discover: 'Discover',
  prd: 'PRD',
  plan: 'Plan',
  execute: 'Build',
  verify: 'Check',
  review: 'Review',
  ship: 'Ship',
  learn: 'Learn',
  closed: 'Closed',
};
/** The steps `cairn step` can record, by stage. The fix track uses review and ship. */
export const STEPS: Partial<Record<Stage, readonly string[]>> = {
  repro: ['asking'],
  discover: ['asking'],
  prd: ['drafting', 'checking', 'drawing', 'approving', 'asking'],
  // Past the PRD approval the run is hands-off: no step waits on the user until the pull request is open.
  plan: ['drafting', 'checking'],
  execute: ['wrapping'],
  verify: ['testing', 'on-track', 'scanning', 'fixing'],
  review: ['reviewing', 'fixing', 'rechecking'],
  ship: ['recording', 'opening-pr'],
};
/** `cairn step clear` drops the recorded step: the way out of `asking` at a stage with no other step. */
export const STEP_CLEAR = 'clear';
export const STEP_LABEL: Record<string, string> = {
  drafting: 'drafting',
  checking: 'builder check',
  drawing: 'drawing the visual brief',
  recording: 'writing the record',
  testing: 'running tests',
  wrapping: 'wrapping up phase',
  'on-track': 'on-track review',
  scanning: 'scanning for secrets',
  fixing: 'fixing',
  reviewing: 'reviewing',
  rechecking: 're-checking',
  approving: 'waiting on approval',
  asking: 'waiting for your answer',
  'opening-pr': 'opening the PR',
};
export interface Step {
  stage: Stage;
  name: string;
  count?: number;
  at: string;
}
/**
 * `quick` is a small change that is not a bug: one task, one review, no PRD; `cairn escalate` turns it into a feature plan.
 * `batch` is many Linear tickets in one run: a task per group of tickets, no PRD, one review (batch.ts).
 */
export type Track = 'feature' | 'fix' | 'quick' | 'batch';
export const LEVELS = ['mvp', 'standard', 'polished'] as const;
export type Level = (typeof LEVELS)[number];
export const isLevel = (v: unknown): v is Level => (LEVELS as readonly unknown[]).includes(v);
export const LEVEL_LABEL: Record<Level, string> = { mvp: 'MVP', standard: 'Standard', polished: 'Polished' };
export type Complexity = 'simple' | 'standard' | 'complex';
export type TaskStatus = 'pending' | 'in_progress' | 'done';
export const SUBSTEPS = ['implementing', 'reviewing', 'fixing', 'merging', 'blocked'] as const;
export type Substep = (typeof SUBSTEPS)[number];
export type PhaseStatus = 'pending' | 'in_progress' | 'awaiting_approval' | 'done';

export interface Approval {
  at: string;
  /** `brief`: the user approved the milestone brief this plan belongs to, and the CLI built the PRD from its tickets. */
  via: 'agent' | 'human' | 'brief';
  /** With `via: 'brief'`: the milestone run whose brief covers this plan. */
  milestone?: string;
  note?: string;
  hash?: string;
  source?: 'mod' | 'terminal' | 'agent';
  /** Ship only: the plan branch's HEAD when it was approved. Code committed after it needs the approval again. */
  sha?: string;
}

/** A Critical or Required review finding that blocks a task (or the branch) until fixed. */
export interface MustFix {
  label: string;
  area: string;
  cls: string;
  where: string;
  problem: string;
  fix: string;
  /** The reviewer's report file this came from; recording that file again replaces these. */
  report: string;
}

export interface Task {
  id: string;
  name: string;
  /** `prefactor` tasks prepare the code and may cover no requirement. */
  kind?: 'prefactor';
  covers: string[];
  /** The Linear ticket this task builds, set at plan load from the requirements it covers (or the plan's epic). */
  issue?: string;
  /** Every ticket this task builds, when it builds more than one (below Polished, related tickets share a task); `issue` is the first. */
  issues?: string[];
  /** A plan with no Linear tickets yet: the ticket this task goes under when the plan is put in Linear (`ticket:` in plan.md). */
  ticket?: string;
  blockedBy: string[];
  scope: string[];
  complexity: Complexity;
  /** The plan marks this task for a specific builder model (`model:` in plan.md), always with `modelReason`. */
  model?: 'opus' | 'sonnet' | 'haiku';
  modelReason?: string;
  status: TaskStatus;
  substep?: Substep;
  fixRound: number;
  /** Started before the plan locked, while the proofs were still being written or seen failing. */
  earlyStart?: boolean;
  /** Started before its proofs were written (a plan-only load): it may not merge until they have run in its worktree after the lock (`cairn prove --here --task`). */
  proofsLater?: boolean;
  note?: string;
  branch?: string;
  worktree?: string;
  /** Plan-branch commit the task started from. */
  base?: string;
  tip?: string;
  tests?: string;
  /** Plan-branch commit the task's recorded test run was made at. */
  testedCommit?: string;
  doneAt?: string;
  /** ISO time the task first started; kept on resume. */
  startedAt?: string;
  /** The plan's level when the task first started. */
  level?: Level;
  /**
   * Started under lean Standard (0.20.0 on): only a risky or complex task gets a task review, and the merge runs
   * `testQuick` when one is set. Tasks started before 0.20.0, and every task at MVP or Polished, leave it unset.
   */
  lean?: boolean;
  /** Risky tasks (auth, money, deletes data, migrations, public API) get TDD and a reviewer. */
  risky?: boolean;
  riskReason?: string;
  /** Blocking findings recorded by `cairn review record`; the fix brief lists them. */
  mustFix?: MustFix[];
  /** Files `cairn task merge` could not merge; cleared by the next clean merge. */
  mergeConflict?: string[];
  /** Reviews dispatched by `cairn task report` and not yet recorded: the last one recorded decides merge or fix. */
  pendingReviews?: ReviewRole[];
  /** Report path -> content hash and the `Next:` line it printed, so recording the same report again changes nothing. */
  recorded?: Record<string, { hash: string; next: string }>;
}

export type ReviewRole = 'review' | 'security';

export interface Phase {
  id: string;
  name: string;
  status: PhaseStatus;
  /** Its tasks may start once their own blocked_by are done, without waiting for the earlier phase to finish. */
  overlap?: boolean;
  tasks: Task[];
  verdict?: { result: 'green' | 'yellow' | 'red'; at: string; commit: string; note?: string };
}

export interface Evidence {
  result: 'pass' | 'fail';
  at: string;
  note?: string;
  blocking?: number;
}

/** One run of an end-state proof, tied to the proof files and the commit it ran on. */
export interface ProofRun {
  result: 'pass' | 'fail';
  at: string;
  /** The commit it ran on; unset when the checkout moved during the run. */
  head?: string;
  tail: string;
  /** Full output, under the git common dir (not committed). */
  log?: string;
  /** filesHash of the proof's files at the run. */
  files: string;
  /** Where the run's screenshots are, and a hash of them: a new run clears the verdict. */
  shotsDir?: string;
  shots?: string;
  /** The visual checker's verdict on this run's screenshots. */
  judged?: { result: 'pass' | 'fail'; at: string; note?: string };
}

/** A runnable check that says when part of the plan is done. Written before the build; add-only once the plan is approved. */
export interface EndProof {
  id: string;
  covers: string[];
  run: string;
  /** The proof's code, repo-relative. Locked at plan approval: builders may not edit or remove it. */
  files: string[];
  /** Screenshot names the run must write to $CAIRN_SHOTS as <name>.png; a visual checker judges them against `look`. */
  shots?: string[];
  look?: string;
  /** A guard proof pins behavior that already works: green from the start instead of red. */
  expect?: 'pass';
  /** Added during the build (`cairn prove add`); listed at ship. */
  added?: { at: string; note?: string; /** The locked proof this one corrects: that one is known wrong, stays red, and is left out of runs that name no proof. */ corrects?: string };
  /** Minutes this proof may run before it is stopped; else `proofTimeoutMinutes`, else 10. */
  timeout?: number;
  /** Set when the user chose to retire this locked proof because the proof itself was wrong; `by` is the corrected proof that replaces it. A retired proof never runs and never blocks. */
  retired?: { at: string; by: string; reason: string };
  /** filesHash recorded when locked. */
  lock?: string;
  /** filesHash of the files when a red run was last seen: the plan approval needs it for each new proof. */
  seenRed?: string;
  last?: ProofRun;
}

export interface EndProofs {
  /** Set by `cairn new` on feature plans: Standard and Polished need proofs before the plan approval. */
  required?: boolean;
  /** Hash of proofs.md when loaded. */
  hash?: string;
  list: EndProof[];
  notProvable: { id: string; reason: string }[];
  /**
   * proofs.md says `server: shared`: its proof configs reuse the server cairn starts (`proofServer`). Only then does
   * cairn start one: a proof written to start its own server would find the port taken.
   */
  sharedServer?: boolean;
}

export interface DriftEntry {
  path: string;
  at: string;
  reason: string;
  task?: string;
  acked?: { at: string; note?: string };
}

export const SUGGESTION_AREAS = ['tests', 'security', 'perf', 'quality', 'ux', 'docs'] as const;
export const SUGGESTION_SOURCES = ['task-review', 'branch-review', 'check', 'implementer', 'plan', 'user', 'mvp', 'security-review'] as const;

/** A recommended piece of future quality work. A suggestion with `resolves` closes another one. */
export interface Suggestion {
  id: string;
  area: (typeof SUGGESTION_AREAS)[number];
  text: string;
  where: string[];
  from: (typeof SUGGESTION_SOURCES)[number];
  at: string;
  /** `<slug>:<id>` of the suggestion this entry closes. */
  resolves?: string;
  /** `<slug>:<id>` of a suggestion this entry records one decline of. */
  declines?: string;
  /** `<slug>:<id>` of a suggestion this entry marks as blocking its milestone. */
  blocks?: string;
  /** This follow-up must be fixed before the plan's Linear milestone closes: filed into that milestone, not the follow-up project. */
  blocksMilestone?: boolean;
  /** `<slug>:<id>` of the suggestions this entry groups into one; they count as merged. */
  merges?: string[];
  dismissed?: boolean;
  note?: string;
  /**
   * A hardening item is a follow-up an MVP plan leaves behind: it skips the close cap, the open count and expiry.
   * A moved item is a note a pass moved out as too big: it skips the close cap and expiry too, and is always filed in
   * Linear at close (unless filing is off).
   */
  kind?: 'hardening' | 'moved';
  /** The test command a failing-suite hardening item is about; at most one stays open per command. */
  testCmd?: string;
  /** The Linear issue this follow-up was filed as, once sent. */
  linear?: string;
}

export interface LogEntry {
  at: string;
  event: string;
  detail?: string;
  override?: string;
}

export interface State {
  schema: 1;
  slug: string;
  title: string;
  track: Track;
  /** Feature plans only. Read through `levelOf`; absent reads as Standard. */
  level?: Level;
  /** The cairn version that created the plan. */
  cairnVersion?: string;
  branch: string;
  base: string;
  created: string;
  updated: string;
  stage: Stage;
  /** Every stage entry, oldest first. Plans made before this field have none. */
  stageHistory?: { stage: Stage; at: string }[];
  paused: { at: string; mode: 'drain' | 'now'; handoffHash?: string } | null;
  approvals: { prd?: Approval; plan?: Approval; ship?: Approval };
  /** The branch the plan's pull request goes into, when that is not `base` (the branch the plan started from, which the review diffs read). */
  target?: string;
  /** Set by `cairn milestone start`: the milestone run this plan is one part of. */
  milestone?: string;
  /** The plan's pull request, set by `cairn pr open`: `draft` while anything is not done. */
  pullRequest?: { url: string; draft: boolean; /** The branch it merges into, as GitHub has it. */ base?: string; /** How many things the pull request lists as not done. */ notDone?: number; /** Opened as a draft while the slow tests had still to run on its code. */ awaitingSlow?: boolean; at: string; head: string };
  /** Merges of the base that `cairn merge-check` made itself, cleanly: commits it can vouch for after the approval. */
  baseMerges?: string[];
  /**
   * Set by `cairn new --after`: the plan whose branch this one started on. `cairn next` (restack) clears it once that
   * plan has merged. `tip` is that branch's head when last merged in: a deleted base branch counts as merged only when
   * the tip is in the main branch (or its pull request merged).
   */
  stackedOn?: { slug: string; branch: string; tip?: string };
  /** The branch of the plan this one was stacked on, once that plan merged: a pull request still pointing there is moved. */
  unstackedFrom?: string;
  /** The last head `cairn merge-check` saw the tests pass on. Only plan-folder commits since it skip the tests. */
  mergeChecked?: string;
  planHash?: string;
  /** Choices about how to build that the run made itself, past a `how` check. The PR lists them. */
  calls?: Ledger[];
  /** Parts of the goal the run could not meet, past a `what` check. Any entry makes the PR a draft. */
  notDone?: Ledger[];
  /** What the check, review or ship stage is doing now. Cleared when the stage changes. */
  step?: Step;
  repro?: { cmd: string; tail: string; at: string };
  /** A quick plan's goal, given when it starts: what changes and what must stay as it is. */
  intent?: { text: string; at: string };
  /** `notes`: a pass over the user's own notes (/cairn:pass), kept in the plan folder as notes.md. */
  source?: 'notes';
  /**
   * The visual brief (`cairn visual`): a page that shows the PRD as drawings, to approve from. Absent or off: the PRD is
   * approved from its text. `page` holds the hashes of the prd.md and visual.yaml it was drawn from, `built` when it was
   * updated to what was built, and `copy` the private page on claude.ai with the hash of the file it was made from.
   */
  visual?: { on: boolean; page?: { at: string; prd: string; data: string }; built?: { at: string }; copy?: { at: string; url: string; html: string } };
  configHash?: string;
  /** The setup, test and build commands the user last approved, shown as old → new when they change. */
  approvedCommands?: { setup?: string; test?: string; build?: string; proofSetup?: string; proofServer?: string; testSlow?: string; testSlowSetup?: string };
  phases: Phase[];
  /** End-state proofs (proofs.md), loaded with the plan. */
  endProofs?: EndProofs;
  evidence: { verify?: Evidence; review?: Evidence };
  drift: DriftEntry[];
  suggestions?: Suggestion[];
  /** Blocking findings from the whole-branch review (`cairn review record branch`). */
  branchMustFix?: MustFix[];
  /** The last red test run (task done, task merge, phase finish, cairn test, merge-check); a green run clears it. The fix brief shows it. */
  lastRed?: { at: string; log: string; failing: string[]; task?: string };
  /** The commit the last green full-suite run (not a quick one) ran on; Check's pass needs it to cover the current code. */
  lastGreen?: { commit: string; at: string };
  /** The last run of the slow suite (`cairn test --slow`), and the commit it ran on. */
  lastSlow?: SlowRun;
  /** The last `plan load` read plan.md alone (`--plan-only`): the proofs in state may be behind proofs.md. */
  planOnly?: boolean;
  /** The plan branch's commit when the build ended and Check began. A proof that passed at or after it counts in Check. */
  buildEnd?: string;
  /** Present only on plans that pulled Linear issues in (`cairn linear import`). */
  linear?: LinearLink;
  log: LogEntry[];
}

/** Linear status types (a team's statuses each have one). */
export const LINEAR_DONE_TYPES = ['completed', 'canceled', 'duplicate'] as const;

/** One Linear issue a plan pulled in, or one it knows about through a link. */
export interface LinearIssue {
  key: string;
  title: string;
  url?: string;
  /** The issue's status type in Linear when last read: backlog, unstarted, started, completed, canceled. */
  stateType?: string;
  stateName?: string;
  milestone?: string;
  /** Key of the parent issue, when this is a sub-issue. */
  parent?: string;
  /** Keys of issues that block this one, in Linear. */
  blockedBy: string[];
  /** Label names, as last read. */
  labels?: string[];
  /** Hash of the description last written to `issues/<KEY>.md`: a change after the PRD approval is noted on refresh. */
  descriptionHash?: string;
  /** Linear's last-change time, as last read (board snapshots). */
  updatedAt?: string;
  /** FR ids tagged with this key in the PRD, recorded when the PRD is approved. */
  requirements?: string[];
  /** Left out of the plan: the PRD lists it under `## Issues not taken`, or `cairn linear release` dropped it. */
  released?: { at: string; reason: string };
}

export type LinearWriteKind = 'status' | 'comment' | 'relation' | 'statusUpdate' | 'createIssue';

/** A write to Linear that cairn queued and the agent sends through the Linear MCP. */
export interface LinearWrite {
  id: string;
  kind: LinearWriteKind;
  /** Issue key (status, comment, relation), project name (statusUpdate), or suggestion key (createIssue). */
  target: string;
  /** The parameters for the Linear tool, ready to pass as-is. */
  payload: Record<string, unknown>;
  /** What this write is for, in one line, for the person reading the queue. */
  why: string;
  /** Same dedupe key, same write: queueing it again is a no-op. */
  dedupe: string;
  /** The user approves it before it is sent (project status updates). */
  needsApproval?: boolean;
  queuedAt: string;
  sentAt?: string;
  /** What Linear returned: a new issue key, a comment url. */
  ref?: string;
  /** `cairn linear publish`: the epic, or one ticket of the plan, that this createIssue files. */
  publish?: { role: 'epic' | 'ticket'; ticket?: string };
  dropped?: { at: string; note: string };
  /** Tried and not sent (the send failed, no Linear tools, or the user held it): retried at the next sync, but `cairn next` doesn't route for it alone. */
  held?: { at: string; note: string };
  /** ISO time `cairn linear pending --claim` handed this to a sender; for 10 minutes no other sender gets it. `sent` and `hold` clear it. */
  claimedAt?: string;
  /** Handed to a sender before and never marked sent: the earlier send may have reached Linear, so the next sender checks Linear before creating it again. */
  retry?: boolean;
}

/** A change seen on refresh that the plan has to decide about before its phase can finish. */
export interface LinearChange {
  id: string;
  kind: 'link' | 'sub-issue';
  /** The in-plan issue the change touches. */
  key: string;
  /** For a link: the blocker. */
  on?: string;
  /** For a new sub-issue: the issue as Linear has it. */
  issue?: LinearIssue;
  at: string;
  handled?: { at: string; how: 'depends' | 'taken' | 'later' | 'noted' | 'replan' | 'released'; note?: string };
}

export interface LinearLink {
  team: string;
  project?: string;
  milestone?: string;
  /** Key of the parent issue whose sub-issues the plan works through. */
  epic?: string;
  /** How the plan picked its issues, as the user gave it ("SAV-100", "milestone:M1"). */
  selection?: string;
  issues: LinearIssue[];
  /** Issues outside the plan that in-plan issues reference (blockers, an epic's other sub-issues), as last read. */
  known: LinearIssue[];
  importedAt: string;
  refreshedAt?: string;
  /** Dependencies found while building, recorded with `cairn linear depends`. */
  depends: { key: string; on: string; reason: string; at: string }[];
  changes: LinearChange[];
  outbox: LinearWrite[];
  /** The pull request url, given to `cairn advance --pr` when the plan moves past ship. */
  pr?: string;
  /** No longer written: `cairn linear settle` checks merged plans since 0.48. Kept so older plans still parse. */
  mergedAt?: string;
  /**
   * Set when the issues carry the cairn-spec label (specced with /cairn:spec): `ok` when every in-plan issue has the
   * label and its sections, so the PRD can be built from them with `cairn linear prd`.
   */
  spec?: { ok: boolean; problems: string[] };
}

/** One part of the slow suite: run whole once, then only its failed files after a fix. */
export interface SlowStep {
  name: string;
  run: string;
  /** Runs only the files in CAIRN_FAILED_FILES (repo paths, space-separated). Unset: a red step is run whole again. */
  rerun?: string;
  /** Globs of the files whose change needs this step. Unset: `testSlowPaths`. */
  paths?: string[];
  /** A fix that touches one of these runs the step whole again (migrations, for a quick database suite). */
  rerunAll?: string[];
}

/** The last slow run: the full one, brought up to date by each rerun of what failed. */
export interface SlowRun {
  commit: string;
  ok: boolean;
  at: string;
  cmd: string;
  tail: string;
  log?: string;
  failing?: string[];
  /** What is red now. No files: cairn could not tell which failed, so the step runs whole again. */
  failed?: { step: string; files: string[] }[];
  /** Part of the suite ran on this commit; the rest last ran on an earlier one. */
  partial?: boolean;
  /** What failed and passed after a fix. */
  fixed?: string[];
  /** What failed, then passed when run again on the same code. */
  flaky?: string[];
}

export interface Config {
  /**
   * Where plan worktrees and milestone sessions run. "auto" (the default) works through Orca when it runs and holds
   * this repository: plan worktrees on its board, sessions in its terminals. "local" never does.
   */
  host?: 'auto' | 'local';
  /** Run in every new plan and task worktree (e.g. install dependencies). CAIRN_MAIN_ROOT is set. */
  setup?: string;
  /** The branch plans' pull requests go into, such as "develop". Unset: the branch the plan started from when it is on origin, else origin's default branch. */
  base?: string;
  test?: string;
  /**
   * Optional quick test command for a lean Standard task's merge, run with CAIRN_CHANGED_FILES (the task's changed
   * paths, space-separated). The full `test` suite still runs at phase finish, verify and the merge check.
   */
  testQuick?: string;
  /**
   * Optional slow suite `test` leaves out, such as tests against a local database stack: one command, or its steps.
   * `cairn test --slow` runs it whole once, at ship, in a worktree of its own; after a fix it runs only what failed.
   */
  testSlow?: string | SlowStep[];
  /** Run in the slow run's worktree after `setup` and before the first step, such as `plat dev --api`. */
  testSlowSetup?: string;
  /** More commands that run the slow suite whole (`plat ci`): refused in a plan's session, as each step's `run` is. */
  testSlowGuard?: string[];
  /** Globs of the files whose change needs `testSlow`. Unset: any change does. */
  testSlowPaths?: string[];
  /** Run a red `test` or `testQuick` once more before reporting it; a pass on the rerun is recorded as flaky. Off unless true. */
  testRerunOnRed?: boolean;
  build?: string;
  start?: string;
  seed?: string;
  appTypes?: string[];
  maxParallel: number;
  autoCommit: boolean;
  worktreeRoot?: string;
  resumeFreshAfterMinutes?: number;
  fixMaxFiles?: number;
  /** A quick change's ceiling: files changed (default 5) and lines added or removed outside tests (default 150). */
  quickMaxFiles?: number;
  quickMaxLines?: number;
  reproTimeoutMinutes?: number;
  /** How long one test run may take before it is stopped and reported as timed out. Default 30. */
  testTimeoutMinutes?: number;
  /** How long one proof may run before it is stopped and recorded as timed out; a proof's own `timeout` wins. Default 10. */
  proofTimeoutMinutes?: number;
  /**
   * Run once by `cairn prove`, in the proof's own worktree, before the first proof: what the proofs stand on, such as
   * the local stack (`plat dev --api`). It gets CAIRN_PORT. A failing setup stops the run before any proof runs.
   */
  proofSetup?: string;
  /**
   * The app server every proof of one `cairn prove` shares: started once on CAIRN_PORT after the setup, waited on
   * until it accepts connections, and stopped (its whole process group) after the last proof. Proofs see
   * CAIRN_SERVER=1 and reuse it instead of starting their own.
   */
  proofServer?: string;
  /** No longer read: the level decides proofs (Polished only). Kept so old configs still parse. */
  proofs?: 'on' | 'off';
  /** The level `/cairn:new` pre-selects: mvp, standard or polished. Standard when unset. */
  defaultLevel?: string;
  /** Opt-in Linear link. Without it, nothing Linear-related runs. */
  linear?: LinearConfig;
  /** Milestone runs: how many plans build at once (default 2) and the spending cap, in US dollars, of each plan's background session (default 15). */
  milestone?: { maxPlans?: number; budgetUsd?: number };
  /**
   * `publish: "claude"`: the session keeps a private copy of each visual brief and milestone page on claude.ai, for reading
   * away from this machine. Off unless set: it sends what the plan says to claude.ai (references/visual-copy.md).
   */
  visual?: { publish?: 'claude' };
  /** Codex only: a model name per cairn tier for `spawn_agent`. Unset tiers use the session's model (references/hosts.md). */
  codex?: { models?: Partial<Record<'haiku' | 'sonnet' | 'opus', string>> };
}

export interface LinearConfig {
  /** Team key, e.g. "SAV". */
  team: string;
  /** Status names to use. By default cairn moves issues by status type (started, completed); review has no type, so without `inReview` that move is a comment. */
  statuses?: { inProgress?: string; inReview?: string; done?: string; /** Where tickets go when their pull request is closed without merging. Default: the unstarted status type. */ todo?: string };
  /** The workspace this repo's tickets live in, as in `linear.app/<workspace>/…`. Updates for any other workspace are refused. */
  workspace?: string;
  /** Issues with this label make the plan foundational: an explicit, approved approach. Default "foundational". */
  foundationalLabel?: string;
  /** Which open follow-ups a close files as Linear issues: ordinary ones only (default), all (hardening too), or none. */
  fileFollowUps?: 'ordinary' | 'all' | 'none';
  /**
   * The Linear project filed follow-ups go to, with no milestone, so milestones hold planned work only. Unset: the plan's
   * own project and milestone, as before. A follow-up marked blocks-milestone always stays in the plan's project and milestone.
   */
  followUpProject?: string;
  /** The label a blocks-milestone follow-up carries in Linear. Default "blocks-milestone". */
  blocksMilestoneLabel?: string;
}

/** One entry of `calls` or `notDone`: the command, the check it passed, and the reason given. */
export interface Ledger {
  at: string;
  event: string;
  what: string;
  why: string;
}
