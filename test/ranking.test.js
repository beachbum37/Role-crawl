import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rank } from '../lib/ranking.js';
import { routinesNow, monthlyStatus, isoWeek, bdBetween } from '../lib/routines.js';
import { normalizeRoutine } from '../lib/config.js';
import { dayInfo } from '../lib/bizdays.js';

const R = [
  { id: 'm1', title: 'Refresh', start_day: 2, end_day: 4 },
  { id: 'm2', title: 'Stability', start_day: 5 },
  { id: 'm3', title: 'BI ultimate', start_day: 5, end_day: 8, lead: 4 },
  { id: 'm6', title: 'Trend', start_day: 10 },
  { id: 'm7', title: 'Cohort', start_day: 10, cadence: 'quarterly' },
].map((r) => normalizeRoutine(r));
const C = [
  { id: 'a', title: 'Isaac', project: 'BI/PD limit severity', done: false },
  { id: 'b', title: 'Chandah', project: 'Standard market strategy', done: false },
  { id: 'c', title: 'Forecast', project: 'Bottom-line forecast', done: false },
];
const at = (y, m, d) => new Date(y, m - 1, d, 9);
const now = (date, done = new Set()) => routinesNow(R, { now: date, day: dayInfo(date, {}), hcfg: {}, isDone: (id, p) => done.has(id + '@' + p) });

test('monthly status ladder', () => {
  const r = R[0];
  assert.equal(monthlyStatus(r, 5, false).k, 'late');
  assert.equal(monthlyStatus(r, 3, false).k, 'due');
  assert.equal(monthlyStatus(R[1], 3, false).k, 'soon');
  assert.equal(monthlyStatus(R[2], 1, false).k, 'soon'); // 4-day lead
  assert.equal(monthlyStatus(R[1], 1, false).k, 'later');
});

test('merge: urgent routines, then commitments in your order, then later routines', () => {
  const { open } = rank({ routines: now(at(2026, 12, 3)), commitments: C });
  assert.deepEqual(open.map((x) => x.id), ['m1', 'm2', 'm3', 'a', 'b', 'c', 'm6']);
  assert.deepEqual(open.map((x) => x.rank), [1, 2, 3, 4, 5, 6, 7]);
});

test('weekly priorities lift matching commitments, in priority order', () => {
  const pri = [{ text: 'Forecast first', project: 'Bottom-line forecast' }, { text: 'Chandah', project: 'Standard market strategy' }];
  const { open } = rank({ routines: [], commitments: C, priorities: pri });
  assert.deepEqual(open.map((x) => x.id), ['c', 'b', 'a']);
  assert.equal(open[0].st.l, 'Priority 1');
});

test('done routines drop out per period; quarterly only in Jan/Apr/Jul/Oct', () => {
  const d = at(2026, 12, 7); // business day 5
  const { open, done } = rank({ routines: now(d, new Set(['m2@2026-12'])), commitments: [{ ...C[0], done: true }] });
  assert.deepEqual(open.map((x) => x.id), ['m1', 'm3', 'm6']);
  assert.deepEqual(done.map((x) => x.id).sort(), ['a', 'm2']);
  assert.equal(now(d).some((r) => r.id === 'm7'), false);
  assert.equal(now(at(2027, 1, 5)).some((r) => r.id === 'm7'), true);
});

test('weekly routines: lead window, due today, overdue, done per ISO week', () => {
  const w = [normalizeRoutine({ id: 'w', title: 'Isaac note', cadence: 'weekly', weekday: 'Friday', lead: 1 })];
  const st = (date, done = false) => routinesNow(w, { now: date, day: dayInfo(date, {}), hcfg: {}, isDone: () => done })[0].st.k;
  assert.equal(st(at(2026, 12, 1)), 'later'); // Tuesday
  assert.equal(st(at(2026, 12, 3)), 'soon');  // Thursday
  assert.equal(st(at(2026, 12, 4)), 'due');   // Friday
  assert.equal(st(at(2026, 12, 5)), 'late');  // Saturday, not done
  assert.equal(st(at(2026, 12, 4), true), 'done');
  // Christmas Friday: moves to the next business day (Monday Dec 28)
  const x = routinesNow(w, { now: at(2026, 12, 24), day: dayInfo(at(2026, 12, 24), {}), hcfg: {}, isDone: () => false })[0];
  assert.equal(x.dueDate, '2026-12-28');
  assert.equal(isoWeek(at(2026, 12, 4)), '2026-W49');
  assert.equal(bdBetween(at(2026, 12, 24), at(2026, 12, 28), {}), 1);
});

test('normalizeRoutine rejects bad specs', () => {
  assert.throws(() => normalizeRoutine({ id: 'x', title: 'x', cadence: 'weekly', weekday: 'Sunday' }));
  assert.throws(() => normalizeRoutine({ id: 'x', title: 'x', start_day: 6, end_day: 3 }));
  assert.throws(() => normalizeRoutine({ id: 'x', title: 'x', cadence: 'daily' }));
});
