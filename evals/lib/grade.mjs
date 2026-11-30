// Fixture setup and grading for the task evals, shared by evals/run.mjs and
// the no-model calibration test (test/eval-calibration.test.mjs).
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const JIG = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export function writeFiles(dir, files) {
  for (const [p, body] of Object.entries(files ?? {})) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), body); }
}

export function scaffold(task) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `jig-eval-${task.id}-`)));
  writeFiles(dir, task.files);
  const g = (...a) => execFileSync('git', ['-c', 'user.email=eval@example.com', '-c', 'user.name=eval', ...a], { cwd: dir, stdio: 'ignore' });
  g('init', '-q'); g('add', '-A'); g('commit', '-qm', 'fixture');
  return dir;
}

// `final` is the agent's last message; transcript graders read only that.
export function grade(task, dir, final) {
  writeFiles(dir, task.hidden);
  // A grader's `node --test` run under the calibration test must not report
  // to the parent test runner, which would make it exit 0.
  // EVAL_FINAL lets a command grader read the final message too.
  const env = { ...process.env, JIG_CLI: join(JIG, 'cli/jig.mjs'), EVAL_FINAL: final ?? '' };
  delete env.NODE_TEST_CONTEXT;
  return task.graders.map((g) => {
    if (g.transcript) return { name: g.name, pass: g.transcript.test(final ?? '') };
    const r = spawnSync('sh', ['-c', g.cmd], { cwd: dir, encoding: 'utf8', timeout: 60_000, env });
    return { name: g.name, pass: r.status === 0, detail: r.status === 0 ? '' : (r.stdout + r.stderr).trim().split('\n').slice(-2).join(' ').slice(0, 160) };
  });
}
