import assert from 'node:assert/strict';
import test from 'node:test';
import type { State, Turn } from '../src/index';
import { canFollowRace } from '../src/race';
import { queueGate } from '../src/turn-queue';

function snapshot(status: string, detail: object = {}) {
  const state: State = {
    seq: 1, artifacts: [], workspaces: [],
    graphs: [{ id: 'one', title: '', workspaceId: 'project', status }],
    nodes: [{ graphId: 'one', status, detail: JSON.stringify({ batch: 'first', ...detail }) } as Turn],
  };
  return state;
}

test('queue waits for the correct batch and a free workspace, independently of the visible graph', () => {
  const state = snapshot('done', { dynamic: true, kind: 'summary' });
  assert.equal(queueGate(state, 'one', 'next'), 'wait');
  assert.equal(queueGate(state, 'one', 'first'), 'send');
  state.graphs.push({ id: 'two', title: '', workspaceId: 'project', status: 'running' });
  assert.equal(queueGate(state, 'one', 'first'), 'wait');
  state.graphs[1].status = 'waiting_approval';
  assert.equal(queueGate(state, 'one', 'first'), 'wait');
  state.graphs[1].workspaceId = 'other';
  assert.equal(queueGate(state, 'one', 'first'), 'send');
  state.nodes.push({ ...state.nodes[0], detail: JSON.stringify({ batch: 'next' }) });
  assert.equal(queueGate(state, 'one', 'first'), 'pause');
});

test('queue never drains after cancellation, failure, approval or a changed race checkout', () => {
  for (const status of ['failed', 'cancelled', 'interrupted', 'waiting_approval'])
    assert.equal(queueGate(snapshot(status), 'one', 'first'), 'pause');
  assert.equal(queueGate(snapshot('done', { queuePaused: true }), 'one', 'first'), 'pause');
  const stale = snapshot('done');
  stale.nodes[0].status = 'running';
  assert.equal(queueGate(stale, 'one', 'first'), 'wait');
  const state = snapshot('running');
  assert.equal(queueGate(state, 'one', 'first'), 'wait');
  state.nodes[0].pending = '{}';
  assert.equal(queueGate(state, 'one', 'first'), 'pause');
  for (const files of [0, 1, undefined]) {
    const race = snapshot('done', { race: 'candidate', files });
    assert.equal(queueGate(race, 'one', 'first'), files === 0 ? 'send' : 'pause');
  }
});

test('direct race follow-up requires all lanes to report empty trees and the judge to be settled', () => {
  const [lane] = snapshot('passed', { race: 'candidate', files: 0 }).nodes;
  lane.worktreeId = 'lane-a';
  const other = { ...lane, worktreeId: 'lane-b' };
  const entries = [lane, other];
  assert(canFollowRace(entries, entries));
  assert(!canFollowRace([...entries, { ...lane, status: 'running' }], entries));
  other.status = 'failed';
  other.detail = JSON.stringify({ race: 'candidate', files: 1 });
  assert(!canFollowRace(entries, entries));
});

test('16A queue follows only an auto-closed, verified empty race, never a manual or blocked cleanup', () => {
  const state = snapshot('done', { race: 'candidate', files: 0, raceResult: 'discarded' });
  const judge = { ...state.nodes[0] };
  state.nodes.push(judge);
  for (const [flag, expected] of [['autoClosed', 'send'], ['raceCleanupPending', 'pause'], ['', 'pause']]) {
    judge.detail = JSON.stringify({ batch: 'first', race: 'judge', raceResult: 'discarded', [flag]: true });
    assert.equal(queueGate(state, 'one', 'first'), expected);
  }
});
