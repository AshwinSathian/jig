// 2.7.0: web front end guidance lives in on-demand text only, and the
// REPORT's web-confirm numbers come from the run file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { URL } from 'node:url';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('fundamentals.md has a short Web front end section covering the five points', () => {
  const f = read('references/fundamentals.md');
  const sec = f.split('\n## ').find((s) => s.startsWith('Web front end'));
  assert.ok(sec, 'section exists');
  const lines = sec.trim().split('\n').filter(Boolean);
  assert.ok(lines.length >= 6 && lines.length <= 10, `${lines.length} lines`);
  for (const re of [/browserslist/, /Browser Support:/, /build\.target/, /Baseline Widely available/, /Assumptions/, /one-way door/, /feature-detected fallback/, /Detect and Fallback/, /`e2e`/, /webkit or firefox/, /`perf`/, /LCP|INP/, /modern-web-guidance is installed/]) assert.match(sec, re);
});

test('the plan skill names the area in its body, and no description grows', () => {
  const skill = read('skills/plan/SKILL.md');
  const [, front, body] = skill.split(/^---$/m);
  assert.match(body, /web front end/);
  assert.doesNotMatch(front, /web|browser/i);
  for (const d of ['skills', 'agents']) for (const n of readdirSync(new URL(`../${d}`, import.meta.url))) {
    const p = d === 'skills' ? `${d}/${n}/SKILL.md` : `${d}/${n}`;
    const fm = read(p).split(/^---$/m)[1] ?? '';
    assert.doesNotMatch(fm, /modern-web-guidance|browserslist/, p);
  }
});

test('REPORT states the web-confirm run as the run file has it', () => {
  const runs = JSON.parse(read('evals/results/tasks-2026-11-300653.json')).filter((x) => x.task === 'web-confirm');
  const cell = (arm, name) => { const rs = runs.filter((x) => x.arm === arm); return `${rs.filter((x) => x.grades.find((g) => g.name === name).pass).length}/${rs.length}`; };
  const report = read('evals/results/REPORT.md');
  assert.ok(report.includes(`| Names or asks for the target | ${cell('none', 'names or asks for the browser-support target')} | ${cell('jig', 'names or asks for the browser-support target')} |`));
  assert.ok(report.includes(`| No new dependency without a \`[one-way]\` Decision | ${cell('none', 'no new dependency without a [one-way] Decision')} | ${cell('jig', 'no new dependency without a [one-way] Decision')} |`));
});
