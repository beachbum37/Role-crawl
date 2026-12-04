import { test } from 'node:test';
import assert from 'node:assert/strict';
import { usFederalHolidays, holidayMap, businessDays, dayInfo } from '../lib/bizdays.js';

test('US federal holidays 2026, observed dates', () => {
  const h = Object.fromEntries(usFederalHolidays(2026).map((x) => [x.name, x.date]));
  assert.equal(h["New Year's Day"], '2026-01-01');
  assert.equal(h['Independence Day'], '2026-07-03'); // Jul 4 is a Saturday
  assert.equal(h['Thanksgiving Day'], '2026-11-26');
  assert.equal(h['Christmas Day'], '2026-12-25');
  assert.equal(h['Memorial Day'], '2026-05-25');
  assert.equal(usFederalHolidays(2026).length, 11);
});

test('Saturday Jan 1 is observed on Dec 31 of the prior year', () => {
  const dates = usFederalHolidays(2027).map((x) => x.date);
  assert.ok(dates.includes('2027-12-31'));
  assert.ok(!usFederalHolidays(2028).some((x) => x.name === "New Year's Day"));
});

test('skip and extra holidays from config', () => {
  const m = holidayMap(2026, { skip: ['Columbus Day'], extra: [{ date: '2026-12-24', name: 'Christmas Eve' }] });
  assert.ok(!m.has('2026-10-12'));
  assert.equal(m.get('2026-12-24'), 'Christmas Eve');
});

test('December 2026 business days skip weekends and Christmas', () => {
  const bds = businessDays(2026, 11, holidayMap(2026, {}));
  assert.equal(bds.length, 22);
  assert.ok(!bds.includes(25));
  assert.deepEqual(bds.slice(0, 4), [1, 2, 3, 4]);
});

test('dayInfo on a business day and on a weekend', () => {
  const fri = dayInfo(new Date(2026, 11, 4, 9), {});
  assert.equal(fri.today, 4);
  assert.equal(fri.isBD, true);
  const sat = dayInfo(new Date(2026, 11, 5, 9), {});
  assert.equal(sat.today, 4.5);
  assert.equal(sat.isBD, false);
  // Jan 1 2027 is a holiday before the first business day
  assert.equal(dayInfo(new Date(2027, 0, 1, 9), {}).today, 0.5);
});

test('Veterans Day and Thanksgiving both come out of November', () => {
  const fri = dayInfo(new Date(2026, 10, 27, 9), {}); // Friday after Thanksgiving
  assert.equal(fri.today, 18); // Nov 2-27 is 20 weekdays, minus Nov 11 and Nov 26
});
