import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRelay } from '../lib/relay.js';

const CONFIG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'config');

test('checked tasks stay all week, then leave on Monday once copied', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-done-'));
  const fri = createRelay({ configDir: CONFIG, dataDir, now: () => new Date(2026, 11, 11, 16) }); // Friday
  const a = fri.addCommitment({ title: 'Send the severity exhibit', project: 'BI/PD limit severity' });
  const b = fri.addCommitment({ title: 'Refit the tail', project: 'Loss Development' });
  for (const id of [a, b]) fri.db.setCommitmentDone(id, true);
  fri.db.raw.prepare('UPDATE commitments SET done_at=? WHERE id IN (?,?)').run(new Date(2026, 11, 11, 15).toISOString(), a, b); // checked Friday
  const doneTitles = (r) => r.today().done.filter((x) => x.kind === 'commitment').map((x) => x.title).sort();
  assert.deepEqual(doneTitles(fri), ['Refit the tail', 'Send the severity exhibit']);
  fri.db.markCommitmentsCopied([a]);
  assert.deepEqual(doneTitles(fri), ['Refit the tail', 'Send the severity exhibit']); // still this week

  const mon = createRelay({ configDir: CONFIG, dataDir, now: () => new Date(2026, 11, 14, 9) }); // next Monday
  const left = mon.today().done.filter((x) => x.kind === 'commitment');
  assert.deepEqual(left.map((x) => [x.title, x.last_week, x.copied]), [['Refit the tail', true, false]]); // not copied: stays
  mon.db.markCommitmentsCopied([b]);
  assert.deepEqual(doneTitles(mon), []);
  // Unticking and ticking again starts fresh: not copied, so it shows until you copy it.
  mon.db.setCommitmentDone(b, false);
  mon.db.setCommitmentDone(b, true);
  assert.deepEqual(mon.today().done.filter((x) => x.kind === 'commitment').map((x) => [x.title, x.copied]), [['Refit the tail', false]]);
});

test('a monthly job checked in an earlier week leaves once copied, though its month goes on', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-done-'));
  const thu = createRelay({ configDir: CONFIG, dataDir, now: () => new Date(2026, 11, 3, 10) }); // Thursday Dec 3
  const job = thu.today().open.find((x) => x.kind === 'routine' && /^\d{4}-\d{2}$/.test(x.period));
  assert.ok(job, 'a monthly job is listed');
  thu.db.setRoutineDone(job.period, job.id, true);
  thu.db.raw.prepare('UPDATE routine_done SET done_at=? WHERE routine_id=?').run(new Date(2026, 11, 3, 9).toISOString(), job.id);

  const mon = createRelay({ configDir: CONFIG, dataDir, now: () => new Date(2026, 11, 14, 9) }); // Monday Dec 14
  const left = mon.today().done.filter((x) => x.id === job.id);
  assert.deepEqual(left.map((x) => [x.last_week, x.copied]), [[true, false]]); // not copied: stays
  mon.db.markRoutinesCopied([{ id: job.id, period: job.period }]);
  assert.equal(mon.today().done.filter((x) => x.id === job.id).length, 0);
  assert.ok(!mon.today().open.some((x) => x.id === job.id), 'still checked, not back on the open list');
});
