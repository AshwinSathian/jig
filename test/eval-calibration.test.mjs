// Every task grader is shown able to fail and able to pass, with no model
// calls (J23 applied to jig's own evals). For each task in
// evals/tasks/tasks.mjs: the untouched fixture with an empty final message
// fails the task; the committed known-good answer passes every grader; and
// every grader fails on at least one committed input (the untouched fixture
// or a known-bad answer), since a task passes only when all graders do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, URL } from 'node:url';
import { TASKS } from '../evals/tasks/tasks.mjs';
import { CALIBRATION } from '../evals/tasks/calibration.mjs';
import { scaffold, grade, writeFiles } from '../evals/lib/grade.mjs';

const CLI = fileURLToPath(new URL('../cli/jig.mjs', import.meta.url));

function apply(task, answer) {
  const dir = scaffold(task);
  writeFiles(dir, answer?.files);
  for (const p of answer?.remove ?? []) rmSync(join(dir, p), { force: true });
  if (answer?.sh) {
    const r = spawnSync('sh', ['-c', answer.sh], { cwd: dir, encoding: 'utf8', env: { ...process.env, JIG_CLI: CLI } });
    assert.equal(r.status, 0, `${task.id}: answer setup failed: ${r.stderr}`);
  }
  const g = grade(task, dir, answer?.final ?? '');
  rmSync(dir, { recursive: true, force: true });
  return g;
}
const passed = (g) => g.filter((x) => x.pass).map((x) => x.name);
const failed = (g) => g.filter((x) => !x.pass).map((x) => x.name);

test('every task has calibration answers', () => {
  assert.deepEqual(Object.keys(CALIBRATION).sort(), TASKS.map((t) => t.id).sort());
});

for (const task of TASKS) {
  test(`${task.id}: graders fail on bad answers and pass on the known-good one`, () => {
    const cal = CALIBRATION[task.id];
    const untouched = apply(task, null);
    assert.ok(failed(untouched).length > 0, `${task.id} passes on the untouched fixture`);
    const good = apply(task, cal.good);
    assert.deepEqual(failed(good), [], `${task.id} known-good fails: ${JSON.stringify(good.filter((x) => !x.pass))}`);
    const canFail = new Set(failed(untouched));
    for (const bad of cal.bad) {
      const g = apply(task, bad);
      for (const name of bad.fails) {
        assert.ok(g.some((x) => x.name === name), `${task.id}: no grader named "${name}"`);
        assert.ok(failed(g).includes(name), `${task.id}: "${bad.name}" should fail "${name}" but passed (${passed(g).join(', ')})`);
        canFail.add(name);
      }
    }
    for (const g of task.graders) assert.ok(canFail.has(g.name), `${task.id}: grader "${g.name}" never fails on any committed input`);
  });
}
