// 2.6.0: the README's claims are computed from the raw data or match their
// sources. The task table is rebuilt from the 2026-11-30 run files, so an
// edited number fails here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const ARMS = ['none', 'jig', 'planmode', 'superpowers'];
// The eight head-to-head tasks; later tasks (web-confirm) report on their own.
export const HEAD_TASKS = ['reuse-helper', 'test-conflict', 'n-plus-one', 'auth-route', 'underspecified', 'schema-change', 'tiny', 'slopsquat'];

// One row per arm, task and run: a run that never reached the model (cost 0,
// or killed) is replaced by the same cell from a later file.
function cellsOf() {
  const dir = join(ROOT, 'evals/results');
  // A run made after tuning wording on the task it scores stays out of the
  // table and is reported beside it (README, REPORT).
  const TUNED = new Set(['tasks-2026-11-300723.json']);
  const files = readdirSync(dir).filter((n) => /^tasks-2026-11-30\d*\.json$/.test(n) && !TUNED.has(n)).sort();
  const cells = new Map();
  for (const f of files) for (const x of JSON.parse(readFileSync(join(dir, f), 'utf8'))) {
    if (!HEAD_TASKS.includes(x.task) || x.killed || !(x.usage?.costUsd > 0)) continue;
    cells.set(`${x.arm}|${x.task}|${x.run}`, x);
  }
  return cells;
}

// Per task and arm: passes out of runs, and the opportunity, 100 minus the
// no-plugin pass rate: how much room the task leaves any plugin to show.
export function perTask() {
  const cells = [...cellsOf().values()];
  const out = {};
  for (const t of HEAD_TASKS) {
    out[t] = {};
    for (const a of ARMS) { const rs = cells.filter((x) => x.task === t && x.arm === a); out[t][a] = `${rs.filter((x) => x.pass).length}/${rs.length}`; }
    const none = cells.filter((x) => x.task === t && x.arm === 'none');
    out[t].opportunity = 100 - Math.round((100 * none.filter((x) => x.pass).length) / none.length);
  }
  return out;
}

export function headToHead() {
  const cells = cellsOf();
  const out = {};
  for (const arm of ARMS) {
    const rows = [...cells.values()].filter((x) => x.arm === arm);
    out[arm] = {
      n: rows.length,
      pass: rows.filter((x) => x.pass).length,
      cost: rows.reduce((a, x) => a + x.usage.costUsd, 0) / rows.length,
      turns: rows.reduce((a, x) => a + x.usage.turns, 0) / rows.length,
    };
  }
  return out;
}

const row = (label) => {
  const line = read('README.md').split('\n').find((l) => l.startsWith(`| ${label} |`));
  assert.ok(line, `README has a "${label}" row`);
  return line.split('|').slice(2, -1).map((c) => c.trim());
};

test('the README task table is the 2026-11-30 head-to-head run', () => {
  const h = headToHead();
  for (const a of ARMS) assert.equal(h[a].n, 24, `${a} has 24 completed runs`);
  assert.deepEqual(row('Passed (8 tasks x 3 runs)'), ARMS.map((a) => `${h[a].pass}/24`));
  assert.deepEqual(row('Cost per run'), ARMS.map((a) => `$${h[a].cost.toFixed(2)}`));
  assert.deepEqual(row('Turns per run'), ARMS.map((a) => h[a].turns.toFixed(1)));
  const pct = Math.round((h.jig.cost / h.none.cost - 1) * 100);
  assert.match(read('README.md'), new RegExp(`${pct}% more than no plugin`), `README states jig's overhead as ${pct}%`);
});

test('citations and descriptions match their sources', () => {
  const readme = read('README.md');
  assert.match(readme, /AgentTime \(arXiv 2610\.09944\), Fable 5\.1/);
  assert.doesNotMatch(readme, /Agents miss their own runtimes/);
  assert.doesNotMatch(readme, /Notes a `git commit`/);
  assert.doesNotMatch(readme, /jig fired first every time/);
  assert.match(read('references/security.md'), /worktree[^.]*\(CVE-2026-40068/);
  assert.doesNotMatch(read('references/security.md'), /CVE-2026-33068 and CVE-2026-40068/);
  assert.doesNotMatch(read('SECURITY.md'), /in three places/);
  assert.match(read('SECURITY.md'), /\*\*`jig review`\*\*/);
  assert.doesNotMatch(read('docs/design.md'), /evals\/results\/m2\.md|Trigger set: 20 prompts/);
  for (const cmd of ['jig observe', 'jig hook']) assert.match(readme, new RegExp(`^${cmd}\\b`, 'm'), `CLI table lists ${cmd}`);
  assert.deepEqual(JSON.parse(read('.claude-plugin/plugin.json')).network, { hosts: [] });
});

test('the REPORT per-task table and its opportunity column come from the run files', () => {
  const report = read('evals/results/REPORT.md');
  const p = perTask();
  for (const t of HEAD_TASKS) {
    const line = report.split('\n').find((l) => l.startsWith(`| ${t} |`));
    assert.ok(line, `REPORT has a ${t} row`);
    const c = line.split('|').slice(3, -1).map((x) => x.trim().replace(/\*/g, '').replace(/ †$/, ''));
    assert.deepEqual(c, [...ARMS.map((a) => p[t][a]), String(p[t].opportunity)], t);
  }
  const low = HEAD_TASKS.filter((t) => p[t].opportunity < 34);
  assert.match(report, new RegExp(`Near-zero opportunity: ${low.map((t) => '`' + t + '`').join(', ')}\\.`), 'REPORT names the near-zero tasks');
});

test('the tuned schema-change rerun is reported apart from the table', () => {
  const runs = JSON.parse(read('evals/results/tasks-2026-11-300723.json'));
  const n = `${runs.filter((x) => x.pass).length} of ${runs.length}`;
  for (const f of ['README.md', 'evals/results/REPORT.md']) assert.match(read(f), new RegExp(`tuned[^.]*${n}`, 'i'), f);
});
