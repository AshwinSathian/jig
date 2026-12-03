// Acceptance test for evals/prompt-audit.mjs (away-mode plan, S1, check C1).
// The fixtures hold one auto session with every kind of permission event and
// one default session whose prompt has no hook record, plus one event outside
// the time window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, '..', 'evals', 'prompt-audit.mjs');
const root = join(here, 'fixtures', 'transcripts');
const run = (...args) => execFileSync('node', [script, '--root', root, '--now', '2026-12-02T00:00:00Z', ...args], { encoding: 'utf8' });

test('counts real prompts and attributes jig asks by gate', () => {
  const r = JSON.parse(run('--days', '7', '--json'));
  assert.equal(r.sessions, 2);
  assert.deepEqual(r.modes, { auto: 1, default: 1 });
  // t1, t2, t3, t7 and u1 are permission prompts; t5 is AskUserQuestion; t4 and t6 aren't prompts.
  assert.equal(r.prompts.total, 5);
  assert.equal(r.prompts.jig, 3);
  assert.deepEqual(r.jigAsks, { install: 1, 'protected-test': 1, runner: 1 });
  assert.equal(r.prompts.unattributed, 1, 'u1 has no hook record and no rule reason');
  assert.equal(r.prompts.other, 1, 't3 came from an ask rule');
  assert.equal(r.askUser.n, 1);
  assert.equal(r.approval.jig, '2/3', 't7 was rejected');
});

test('reports waits, denials, stops and context jig added', () => {
  const r = JSON.parse(run('--days', '7', '--json'));
  assert.equal(r.waits.jig.n, 3);
  assert.equal(r.waits.jig.median, 90);
  assert.equal(r.waits.jig.over10m, 1, 't2 waited 700 s');
  assert.equal(r.denied.classifier, 1);
  assert.deepEqual(r.stops, { 'no-verify': 1 });
  assert.equal(r.context.sessionStart.n, 1);
  assert.equal(r.context.asks.n, 3);
  assert.ok(r.context.asks.chars > 100);
});

test('the window excludes older events', () => {
  const r = JSON.parse(run('--days', '60', '--json'));
  assert.equal(r.prompts.jig, 4, 'the 40-day-old install ask is inside a 60-day window');
});

test('prints a readable summary without --json', () => {
  const out = run('--days', '7');
  assert.match(out, /jig asks: 3 of 5 prompts/);
  assert.match(out, /install 1/);
});
