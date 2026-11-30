import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shapeOf } from '../src/shape.ts';
import type { LinearIssue } from '../src/types.ts';

type Issue = Partial<LinearIssue> & { key: string };
const issues = (xs: Issue[]): LinearIssue[] => xs.map((x) => ({ title: `Title ${x.key}`, blockedBy: [], ...x }));

test('shape: the longest chain, the tickets per round, and the links that lengthen it', () => {
  const s = shapeOf(
    issues([
      { key: 'SAV-1' },
      { key: 'SAV-2', blockedBy: ['SAV-1'] },
      { key: 'SAV-3', blockedBy: ['SAV-2'] },
      { key: 'SAV-4', blockedBy: ['SAV-1'] },
      { key: 'SAV-5' },
    ]),
  );
  assert.equal(s.open, 5);
  assert.deepEqual(s.chain, ['SAV-1', 'SAV-2', 'SAV-3']);
  assert.deepEqual(s.rounds, [2, 2, 1]);
  assert.deepEqual(s.links.map((l) => [l.from, l.on, l.without]), [
    ['SAV-2', 'SAV-1', 2],
    ['SAV-3', 'SAV-2', 2],
  ]);
  assert.equal(s.cycle, null);
});

test('shape: a link on an epic holds every open sub-issue, and a link to an epic waits on each of its sub-issues', () => {
  const s = shapeOf(
    issues([
      { key: 'SAV-10' },
      { key: 'SAV-11', parent: 'SAV-10' },
      { key: 'SAV-12', parent: 'SAV-10', blockedBy: ['SAV-11'] },
      { key: 'SAV-20', blockedBy: ['SAV-10'] },
      { key: 'SAV-21', parent: 'SAV-20' },
      { key: 'SAV-22', parent: 'SAV-20' },
      { key: 'SAV-23', parent: 'SAV-20' },
      { key: 'SAV-24', parent: 'SAV-20', stateType: 'completed' },
    ]),
  );
  // Epics are never counted, and neither is finished work.
  assert.equal(s.open, 5);
  assert.deepEqual(s.chain, ['SAV-11', 'SAV-12', 'SAV-21']);
  assert.deepEqual(s.rounds, [1, 1, 3]);
  assert.deepEqual(s.epics, { total: 2, chain: ['SAV-10', 'SAV-20'] });
  assert.deepEqual(s.links[0], { from: 'SAV-20', on: 'SAV-10', epic: true, holds: 3, without: 2 });
});

test('shape: a wide epic link is listed even off the longest chain; a narrow one is not', () => {
  const s = shapeOf(
    issues([
      { key: 'SAV-1' },
      { key: 'SAV-2', blockedBy: ['SAV-1'] },
      { key: 'SAV-3', blockedBy: ['SAV-2'] },
      { key: 'SAV-4', blockedBy: ['SAV-3'] },
      { key: 'SAV-30', blockedBy: ['SAV-1'] },
      { key: 'SAV-31', parent: 'SAV-30' },
      { key: 'SAV-32', parent: 'SAV-30' },
      { key: 'SAV-33', parent: 'SAV-30' },
      { key: 'SAV-40', blockedBy: ['SAV-1'] },
      { key: 'SAV-41', parent: 'SAV-40' },
    ]),
  );
  assert.equal(s.chain.length, 4);
  assert.deepEqual(s.links.find((l) => l.from === 'SAV-30'), { from: 'SAV-30', on: 'SAV-1', epic: true, holds: 3, without: 4 });
  assert.equal(s.links.some((l) => l.from === 'SAV-40'), false);
});

test('shape: a milestone counts only its own tickets and names open blockers outside it', () => {
  const s = shapeOf(
    issues([
      { key: 'SAV-1', milestone: 'M1' },
      { key: 'SAV-2', milestone: 'M1', stateType: 'completed' },
      { key: 'SAV-3', milestone: 'M2', blockedBy: ['SAV-1', 'SAV-2', 'OTH-9'] },
      { key: 'SAV-4', milestone: 'M2', blockedBy: ['SAV-3'] },
    ]),
    issues([{ key: 'OTH-9', stateType: 'started' }]),
    'M2',
  );
  assert.equal(s.open, 2);
  assert.deepEqual(s.chain, ['SAV-3', 'SAV-4']);
  assert.deepEqual(s.waitsOn, ['SAV-1', 'OTH-9']);
});

test('shape: a loop is reported and no chain is', () => {
  const s = shapeOf(issues([{ key: 'SAV-1', blockedBy: ['SAV-2'] }, { key: 'SAV-2', blockedBy: ['SAV-1'] }, { key: 'SAV-3' }]));
  assert.deepEqual(s.cycle, ['SAV-1', 'SAV-2', 'SAV-1']);
  assert.deepEqual(s.chain, []);
  assert.deepEqual(s.links, []);
});
