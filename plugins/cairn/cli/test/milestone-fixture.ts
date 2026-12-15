import { splitMilestone, type MilestoneRecord } from '../src/milestone.ts';
import type { LinearIssue } from '../src/types.ts';

/** A made-up milestone: one plan first, four after it, one of those also waiting on work outside the run. */
const epic = (goal: string) => `## Goal\n${goal}\n\n## In scope\n- what the tickets below say\n\n## Out of scope\n- changing prices, because shops agree those by hand\n\n## Done when\n- a shop has used it for a week`;
const leaf = (what: string, ...checks: string[]) => `## What\n${what}\n\n## Done when\n${checks.map((c) => `- ${c}`).join('\n')}`;
const ISSUES: [key: string, title: string, parent: string | undefined, blockedBy: string[], text: string][] = [
  ['ORD-10', 'Standing orders', undefined, [], epic('A shop stops retyping the same order every week.')],
  ['ORD-11', 'Mark an order as repeating', 'ORD-10', [], leaf('A shop marks an order as repeating, weekly or monthly.', 'the order shows its next date', 'see <issue id="x" label="ORD-12" href="https://example.test/ORD-12" /> for what places it')],
  ['ORD-12', 'Place repeats on their date', 'ORD-10', ['ORD-11'], leaf('The nightly job places each repeat on its date.', 'one order per date, also after a restart', 'it calls `placeOrder`, as the app does')],
  ['ORD-20', 'Pausing and skipping', undefined, ['ORD-10'], epic('A shop on holiday gets no orders.')],
  ['ORD-21', 'Pause a repeat', 'ORD-20', [], leaf('A shop pauses a repeat and starts it again.', 'nothing is placed while it is paused')],
  ['ORD-30', 'Reminders before an order goes out', undefined, ['ORD-10'], epic('Nobody is surprised by an order.')],
  ['ORD-31', 'Email the day before', 'ORD-30', ['OPS-4'], leaf('The shop gets an email the day before.', 'it names the items and has a link to skip')],
  ['ORD-40', 'Out of stock items in a repeat', undefined, ['ORD-10'], leaf('When an item is out of stock the rest of the order is placed.', 'the shop is told which item was left out')],
  ['ORD-50', 'Repeats on the order history page', undefined, ['ORD-10', 'ORD-20'], leaf('The history page marks orders that a repeat placed.', 'a filter shows only those')],
  ['ORD-60', 'Pick an email provider', undefined, [], ''],
  ['ORD-70', 'Try a faster nightly job', undefined, [], ''],
];
export const issues: LinearIssue[] = ISSUES.map(([key, title, parent, blockedBy, text]) => ({ key, title, ...(parent ? { parent } : {}), blockedBy, labels: text ? ['cairn-spec'] : key === 'ORD-60' ? ['Decision'] : [] }));
const known: LinearIssue[] = [{ key: 'OPS-4', title: 'Email account for the shop domain', blockedBy: [], stateType: 'started' }];

export function aRun(extra: Partial<MilestoneRecord> = {}): MilestoneRecord {
  const texts = Object.fromEntries(ISSUES.map(([key, , , , text]) => [key, text]));
  const { plans, out, problems } = splitMilestone(issues, known, new Map(Object.entries(texts)));
  if (problems.length) throw new Error(problems.join('; '));
  return { slug: 'm2-repeats', milestone: 'M2 Repeats', branch: 'milestone/m2-repeats', base: 'main', level: 'standard', proofs: false, plans, out, issues, known, texts, createdAt: '2026-12-01T00:00:00Z', landed: [], ...extra };
}

export const SUMMARY = `outcome: A shop sets an order up once and it goes out on its own until they stop it.
changes:
  - { plan: ORD-10, before: Shops retype the same order every week, after: An order repeats weekly or monthly on its own }
  - { plan: ORD-20, before: There is nothing to pause, after: A shop pauses a repeat and starts it again }
  - { plan: ORD-30, before: An order goes out without notice, after: "An email the day before, with a link to skip" }
  - { plan: ORD-40, before: One missing item stops the order, after: The rest goes out and the shop is told }
  - { plan: ORD-50, before: Every order looks the same in the history, after: Orders placed by a repeat are marked }
needs:
  - { what: An account with the email provider, why: The reminder plan cannot send a real email without it }
drawings:
  - kind: flow
    title: The night before an order
    boxes:
      - { id: job, at: [1, 0], label: Nightly job runs }
      - { id: due, at: [1, 1], label: Due tomorrow?, question: true, covers: [ORD-12] }
      - { id: mail, at: [2, 2], label: Email the shop, mark: new, covers: [ORD-31] }
      - { id: rest, at: [0, 2], label: Nothing to do }
    arrows:
      - { from: job, to: due }
      - { from: due, to: mail, label: "yes" }
      - { from: due, to: rest, label: "no" }
`;
