import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rank, routineStatus, routinesForMonth } from '../lib/ranking.js';

const R = [
  { id: 'm1', title: 'Refresh', start_day: 2, end_day: 4, lead: 2 },
  { id: 'm2', title: 'Stability', start_day: 5, end_day: 5, lead: 2 },
  { id: 'm3', title: 'BI ultimate', start_day: 5, end_day: 8, lead: 4 },
  { id: 'm6', title: 'Trend', start_day: 10, end_day: 10, lead: 2 },
  { id: 'm7', title: 'Cohort', start_day: 10, end_day: 10, lead: 2, months: [1, 4, 7, 10] },
];
const T = [
  { id: 'a', title: 'Isaac', done: false },
  { id: 'b', title: 'Chandah', done: false },
];

test('status ladder', () => {
  assert.equal(routineStatus(R[0], 5, false).k, 'late');
  assert.equal(routineStatus(R[0], 3, false).k, 'due');
  assert.equal(routineStatus(R[1], 3, false).k, 'soon');
  assert.equal(routineStatus(R[2], 1, false).k, 'soon'); // 4-day lead
  assert.equal(routineStatus(R[1], 1, false).k, 'later');
  assert.equal(routineStatus(R[0], 3, true).k, 'done');
});

test('merge: urgent routines, then my tasks in order, then later routines', () => {
  const { open } = rank({ routines: routinesForMonth(R, 12), tasks: T, doneIds: new Set(), today: 3 });
  assert.deepEqual(open.map((x) => x.id), ['m1', 'm2', 'm3', 'a', 'b', 'm6']);
  assert.deepEqual(open.map((x) => x.rank), [1, 2, 3, 4, 5, 6]);
});

test('overdue ranks above due now; done items drop out', () => {
  const { open, done } = rank({ routines: R.slice(0, 3), tasks: [{ ...T[0], done: true }, T[1]], doneIds: new Set(['m2']), today: 5 });
  assert.deepEqual(open.map((x) => x.id), ['m1', 'm3', 'b']);
  assert.deepEqual(done.map((x) => x.id).sort(), ['a', 'm2']);
});

test('quarterly routine only in its months', () => {
  assert.equal(routinesForMonth(R, 12).some((r) => r.id === 'm7'), false);
  assert.equal(routinesForMonth(R, 1).some((r) => r.id === 'm7'), true);
});
