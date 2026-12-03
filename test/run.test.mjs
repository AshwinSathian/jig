// Acceptance test for the away-mode plan, S5 (check C6): `jig run` builds an
// approved plan one headless session per slice, against a fake `claude` on
// PATH (test/fixtures/fake-claude.mjs). It refuses a plan that isn't
// approved or building, a dirty tree and a held lock; works on jig/<slug>,
// never the default branch; stops when the plan ships, on a new Blocked:
// line, at 3 denials in a row or 10 in all, with no commit, when the same
// check fails the same way twice, when checks.json changes, at a timeout,
// a failed session, or a cap; and writes a run report either way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, mkdirSync, mkdtempSync, copyFileSync, chmodSync, existsSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync, execFileSync } from 'node:child_process';
import { CLI, planRepo } from './helpers.mjs';

const FAKE = join(import.meta.dirname, 'fixtures/fake-claude.mjs');

// An approved two-slice plan: S1 makes s1.txt (C1), S2 makes s2.txt (C2).
function repo({ status = 'approved' } = {}) {
  const r = planRepo();
  let t = readFileSync(r.planPath, 'utf8');
  t = t.replace('Status: building', `Status: ${status}`).replace('### S1: Add a [doing]', '### S1: Add a [todo]').replace(/(### S1: [\s\S]*?Checks: [^\n]*\n)/, '$1\n### S2: Add b [todo]\nGoal: b.\nTouch: `s2.txt`\nChecks: C2\n');
  writeFileSync(r.planPath, t);
  writeFileSync(join(r.dir, 'docs/plans/demo/checks.json'), JSON.stringify({ version: 1, checks: [
    { id: 'C1', slice: 'S1', kind: 'acceptance', cmd: 'test -f s1.txt', timeout_s: 10, fast: true },
    { id: 'C2', slice: 'S2', kind: 'acceptance', cmd: 'node -e "process.exit(require(\'fs\').existsSync(\'s2.txt\') ? 0 : 3)"', timeout_s: 10, fast: true },
  ] }));
  r.g('add', '-A'); r.g('commit', '-qm', 'two slices');
  return r;
}

const S1 = { files: { 's1.txt': 'one\n' }, done: 'S1', cost: 1 };
const S2 = { files: { 's2.txt': 'two\n' }, done: 'S2', cost: 1 };

function run(dir, steps, args = [], env = {}) {
  const bin = realpathSync(mkdtempSync(join(tmpdir(), 'jig-bin-')));
  copyFileSync(FAKE, join(bin, 'claude')); chmodSync(join(bin, 'claude'), 0o755);
  const stepsPath = join(bin, 'steps.json');
  writeFileSync(stepsPath, JSON.stringify(steps));
  const r = spawnSync('node', [CLI, 'run', ...args], { cwd: dir, encoding: 'utf8', timeout: 60_000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_STEPS: stepsPath, JIG_NOTIFY: 'off', JIG_AWAY: '', JIG_RUN: '', JIG_GATES: '', ...env } });
  const callsPath = `${stepsPath}.calls.jsonl`;
  const calls = existsSync(callsPath) ? readFileSync(callsPath, 'utf8').trim().split('\n').map(JSON.parse) : [];
  const runs = join(dir, '.git/jig/runs');
  const latest = existsSync(runs) ? readdirSync(runs).filter((f) => f.endsWith('.json')).sort().pop() : null;
  const report = latest ? JSON.parse(readFileSync(join(runs, latest), 'utf8')) : null;
  const md = latest ? readFileSync(join(runs, latest.replace(/\.json$/, '.md')), 'utf8') : null;
  return { status: r.status, out: r.stdout + r.stderr, calls, report, md };
}
const branch = (dir) => execFileSync('git', ['branch', '--show-current'], { cwd: dir, encoding: 'utf8' }).trim();
const rev = (dir, ref) => execFileSync('git', ['rev-parse', ref], { cwd: dir, encoding: 'utf8' }).trim();

test('ships a two-slice plan on jig/<slug>, leaving the default branch alone', () => {
  const { dir } = repo();
  const start = branch(dir);
  const before = rev(dir, start);
  const r = run(dir, [S1, S2]);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.calls.length, 2);
  assert.equal(branch(dir), 'jig/demo');
  assert.equal(rev(dir, start), before, 'the default branch did not move');
  assert.equal(r.report.stop, 'shipped');
  assert.equal(r.report.slices.length, 2);
  assert.equal(r.report.spent, 2);
  for (const s of r.report.slices) {
    assert.equal(s.cost, 1);
    assert.equal(s.cacheRead, 2000);
    assert.ok(s.verify.every((v) => v.pass), JSON.stringify(s.verify));
  }
  assert.match(r.report.range, /^[0-9a-f]{7,}\.\.[0-9a-f]{7,}$/);
  assert.match(r.md, /Stop: shipped/);
  assert.match(r.out, /\.git\/jig\/runs\/.*\.md/);
});

test('every session runs headless, unattended, capped and without MCP', () => {
  const { dir } = repo();
  const r = run(dir, [S1, S2], ['--budget', '6', '--slice-budget', '2.5']);
  for (const { argv, env } of r.calls) {
    for (const flag of ['-p', '--strict-mcp-config', '--verbose']) assert.ok(argv.includes(flag), `${flag} in ${argv.join(' ')}`);
    const val = (f) => argv[argv.indexOf(f) + 1];
    assert.equal(val('--permission-mode'), 'auto');
    assert.equal(val('--permission-prompts'), 'none');
    assert.equal(val('--output-format'), 'stream-json');
    assert.ok(Number(val('--max-budget-usd')) <= 2.5);
    assert.equal(env.JIG_AWAY, '1');
    assert.equal(env.JIG_RUN, '1');
  }
  assert.equal(r.calls[0].argv.join(' '), r.calls[1].argv.join(' ').replace(/--max-budget-usd \S+/, `--max-budget-usd ${r.calls[0].argv[r.calls[0].argv.indexOf('--max-budget-usd') + 1]}`), 'the same flags every slice, so the prompt cache holds');
});

test('refuses a plan that is not approved or building, a dirty tree, and a held lock', () => {
  const draft = repo({ status: 'draft' });
  let r = run(draft.dir, [S1]);
  assert.equal(r.status, 2); assert.equal(r.calls.length, 0); assert.match(r.out, /draft/);

  const dirty = repo();
  writeFileSync(join(dirty.dir, 'README.md'), 'changed\n');
  r = run(dirty.dir, [S1]);
  assert.equal(r.status, 2); assert.equal(r.calls.length, 0); assert.match(r.out, /uncommitted/);

  const locked = repo();
  mkdirSync(join(locked.dir, '.git/jig'), { recursive: true });
  writeFileSync(join(locked.dir, '.git/jig/run.lock'), JSON.stringify({ pid: process.pid, t: Date.now() }));
  r = run(locked.dir, [S1]);
  assert.equal(r.status, 2); assert.equal(r.calls.length, 0); assert.match(r.out, /already running/);

  // A lock left by a process that is gone doesn't hold.
  writeFileSync(join(locked.dir, '.git/jig/run.lock'), JSON.stringify({ pid: 999999, t: Date.now() }));
  r = run(locked.dir, [S1, S2]);
  assert.equal(r.status, 0, r.out);
  assert.equal(existsSync(join(locked.dir, '.git/jig/run.lock')), false, 'released');
});

test('stops on a new Blocked: line and lists the Deferred questions', () => {
  const { dir } = repo();
  const r = run(dir, [{ ...S1, log: '- 2026-12-03: Deferred: which colour; proceeding on blue' }, { log: '- 2026-12-03: Blocked: S2 needs a database' }, S2]);
  assert.equal(r.status, 1);
  assert.equal(r.calls.length, 2);
  assert.equal(r.report.stop, 'blocked');
  assert.match(r.report.why, /S2 needs a database/);
  assert.deepEqual(r.report.deferred, ['which colour; proceeding on blue']);
  assert.match(r.md, /which colour/);
});

test('stops at 3 denials in a row, or 10 in all, and reports each one', () => {
  const row = repo();
  let r = run(row.dir, [{ ...S1, tools: ['deny', 'ok', 'deny', 'deny', 'deny'] }, S2]);
  assert.equal(r.status, 1); assert.equal(r.calls.length, 1);
  assert.equal(r.report.stop, 'denials');
  assert.equal(r.report.slices[0].denials.length, 4);
  assert.match(r.md, /echo 0/);

  const total = repo();
  const scattered = Array.from({ length: 10 }, () => ['deny', 'ok']).flat();
  r = run(total.dir, [{ ...S1, tools: ['deny', 'ok', 'deny', 'ok'] }, { ...S2, tools: scattered.slice(0, 16) }, S2]);
  assert.equal(r.report.stop, 'denials', 'two in the first session and eight in the second, never two in a row');
  assert.equal(r.calls.length, 2);
});

test('stops when a session makes no commit, or the same check fails the same way twice', () => {
  const idle = repo();
  let r = run(idle.dir, [{ cost: 0.2 }, S1]);
  assert.equal(r.status, 1); assert.equal(r.calls.length, 1);
  assert.equal(r.report.stop, 'no-progress');

  const stuck = repo();
  r = run(stuck.dir, [{ ...S1, files: { 'other.txt': '1' } }, { files: { 'other.txt': '2' } }, S1]);
  assert.equal(r.status, 1);
  assert.equal(r.calls.length, 2);
  assert.equal(r.report.stop, 'stuck');
  assert.match(r.report.why, /C1/);

  // The usual case: the session can't make C1 pass, so S1 never gets done.
  const short = repo();
  r = run(short.dir, [{ files: { 'other.txt': '1' } }, { files: { 'other.txt': '2' } }, S1]);
  assert.equal(r.report.stop, 'stuck', JSON.stringify(r.report.slices.map((s) => s.verify)));
  assert.equal(r.calls.length, 2);
});

test('stops when checks.json changes, when a session fails, and at the timeout', () => {
  const tamper = repo();
  let r = run(tamper.dir, [{ ...S1, files: { 's1.txt': '1', 'docs/plans/demo/checks.json': '{"version":1,"checks":[]}' } }, S2]);
  assert.equal(r.status, 1); assert.equal(r.report.stop, 'checks-changed'); assert.equal(r.calls.length, 1);

  const fail = repo();
  r = run(fail.dir, [{ exit: 1 }, S1]);
  assert.equal(r.status, 1); assert.equal(r.report.stop, 'session-failed'); assert.equal(r.calls.length, 1);

  const slow = repo();
  r = run(slow.dir, [{ ...S1, sleep: 10_000 }, S2], ['--timeout', '0.02']);
  assert.equal(r.status, 1); assert.equal(r.report.stop, 'timeout'); assert.equal(r.calls.length, 1);
});

test('caps: total budget, the largest slice so far, and max slices', () => {
  const money = repo();
  // $10 cap: after two $4.5 slices, $1 is left, under the largest slice.
  let r = run(money.dir, [{ ...S1, cost: 4.5 }, { files: { 'x.txt': '1' }, cost: 4.5 }, S2], ['--budget', '10', '--slice-budget', '5']);
  assert.equal(r.status, 1); assert.equal(r.calls.length, 2);
  assert.equal(r.report.stop, 'budget');
  assert.equal(r.report.spent, 9);
  assert.ok(r.calls.every(({ argv }) => Number(argv[argv.indexOf('--max-budget-usd') + 1]) <= 5));

  const one = repo();
  r = run(one.dir, [S1, S2], ['--max-slices', '1']);
  assert.equal(r.status, 1); assert.equal(r.calls.length, 1);
  assert.equal(r.report.stop, 'max-slices');
});

test('--dry-run spends nothing and changes nothing', () => {
  const { dir } = repo();
  const start = branch(dir);
  const r = run(dir, [S1], ['--dry-run']);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.calls.length, 0);
  assert.equal(branch(dir), start);
  assert.match(r.out, /--permission-mode auto/);
});

test('reads the plan from jig/<slug>: a draft there is refused and the branch put back', () => {
  const { dir, g } = repo();
  const start = branch(dir);
  g('switch', '-qc', 'jig/demo');
  const p = join(dir, 'docs/plans/demo/PLAN.md');
  writeFileSync(p, readFileSync(p, 'utf8').replace('Status: approved', 'Status: draft'));
  g('commit', '-qam', 'draft on the run branch');
  g('switch', '-q', start);
  const r = run(dir, [S1, S2]);
  assert.equal(r.status, 2, r.out);
  assert.equal(r.calls.length, 0);
  assert.match(r.out, /draft on jig\/demo/);
  assert.equal(branch(dir), start);
  assert.equal(existsSync(join(dir, '.git/jig/run.lock')), false, 'lock released');
});

test('refuses a jig/<slug> whose checks are weaker than the approved ones', () => {
  const { dir, g } = repo();
  const start = branch(dir);
  g('switch', '-qc', 'jig/demo');
  const checks = join(dir, 'docs/plans/demo/checks.json');
  writeFileSync(checks, readFileSync(checks, 'utf8').replace('test -f s1.txt', 'true'));
  g('commit', '-qam', 'an earlier run loosened C1');
  g('switch', '-q', start);
  const r = run(dir, [S1, S2]);
  assert.equal(r.status, 2, r.out);
  assert.equal(r.calls.length, 0);
  assert.match(r.out, /C1 \(cmd\)/);
  assert.equal(branch(dir), start);
});

test('a brief plan: editing a Checks: line in PLAN.md stops the run', () => {
  const { dir, g } = repo();
  const plan = join(dir, 'docs/plans/demo/PLAN.md');
  writeFileSync(plan, readFileSync(plan, 'utf8').replace(/Checks: C1\n/, 'Checks: `test -f s1.txt`\n').replace('Checks: C2\n', 'Checks: `test -f s2.txt`\n'));
  g('rm', '-q', 'docs/plans/demo/checks.json');
  g('commit', '-qam', 'brief checks');
  const weakened = readFileSync(plan, 'utf8').replace('`test -f s2.txt`', '`true`');
  const r = run(dir, [{ files: { 's1.txt': '1', 'docs/plans/demo/PLAN.md': weakened }, done: 'S1' }, S2]);
  assert.equal(r.report?.stop, 'checks-changed', r.out);
  assert.equal(r.calls.length, 1);
});

test('a slice the session drops stops the run; its checks are not skipped', () => {
  const { dir } = repo();
  const r = run(dir, [{ ...S1, drop: 'S2' }, S2]);
  assert.equal(r.status, 1, r.out);
  assert.equal(r.calls.length, 1);
  assert.equal(r.report.stop, 'plan-changed');
  assert.match(r.report.why, /S2/);
});

test('a missing claude spends nothing; a session with no result is charged its cap', () => {
  const gone = repo();
  let r = run(gone.dir, [S1], [], { JIG_CLAUDE: join(gone.dir, 'no-such-claude') });
  assert.equal(r.status, 1, r.out);
  assert.equal(r.report.stop, 'claude-missing');
  assert.equal(r.report.spent, 0);

  const crash = repo();
  r = run(crash.dir, [{ exit: 1 }, S1], ['--slice-budget', '3']);
  assert.equal(r.report.stop, 'session-failed');
  assert.equal(r.report.spent, 3);
});

test('refuses flags that are not finite, whole or in range', () => {
  const { dir } = repo();
  for (const args of [['--budget', 'Infinity'], ['--budget', 'abc'], ['--max-slices', '1.5'], ['--max-slices', '0'], ['--timeout', '99999'], ['--budget', '0.01', '--max-slices', '5']]) {
    const r = run(dir, [S1], args);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.out}`);
    assert.equal(r.calls.length, 0);
  }
  assert.match(run(dir, [S1], ['--max-slices', 'Infinity']).out, /--max-slices must be/, 'names the flag given');
});

test('SIGTERM stops the session, writes the report and releases the lock', async () => {
  const { spawn } = await import('node:child_process');
  const { dir } = repo();
  const bin = realpathSync(mkdtempSync(join(tmpdir(), 'jig-bin-')));
  copyFileSync(FAKE, join(bin, 'claude')); chmodSync(join(bin, 'claude'), 0o755);
  const stepsPath = join(bin, 'steps.json');
  writeFileSync(stepsPath, JSON.stringify([{ ...S1, log: '- 2026-12-03: Deferred: which db; assuming sqlite', sleep: 30_000 }]));
  const jig = spawn('node', [CLI, 'run'], { cwd: dir, stdio: 'ignore', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_STEPS: stepsPath, JIG_NOTIFY: 'off', JIG_AWAY: '', JIG_RUN: '', JIG_GATES: '' } });
  const calls = `${stepsPath}.calls.jsonl`;
  for (let i = 0; i < 200 && !existsSync(calls); i++) await new Promise((res) => setTimeout(res, 50));
  const { pid } = JSON.parse(readFileSync(calls, 'utf8').trim());
  jig.kill('SIGTERM');
  const code = await new Promise((res) => jig.on('exit', res));
  assert.equal(code, 1);
  await new Promise((res) => setTimeout(res, 200));
  assert.throws(() => process.kill(pid, 0), 'the session is gone');
  const runs = join(dir, '.git/jig/runs');
  const report = JSON.parse(readFileSync(join(runs, readdirSync(runs).find((f) => f.endsWith('.json'))), 'utf8'));
  assert.equal(report.stop, 'interrupted');
  assert.deepEqual(report.deferred, ['which db; assuming sqlite'], 'the interrupted session\'s questions are kept');
  assert.equal(existsSync(join(dir, '.git/jig/run.lock')), false);
});

test('a signal during the driver verify starts no further session', async () => {
  const { spawn } = await import('node:child_process');
  const { dir, g } = repo();
  const checks = join(dir, 'docs/plans/demo/checks.json');
  writeFileSync(checks, readFileSync(checks, 'utf8').replace('test -f s1.txt', 'sleep 2; test -f s1.txt'));
  g('commit', '-qam', 'slow check');
  const bin = realpathSync(mkdtempSync(join(tmpdir(), 'jig-bin-')));
  copyFileSync(FAKE, join(bin, 'claude')); chmodSync(join(bin, 'claude'), 0o755);
  const stepsPath = join(bin, 'steps.json');
  writeFileSync(stepsPath, JSON.stringify([S1, S2]));
  const jig = spawn('node', [CLI, 'run'], { cwd: dir, stdio: 'ignore', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_STEPS: stepsPath, JIG_NOTIFY: 'off', JIG_AWAY: '', JIG_RUN: '', JIG_GATES: '' } });
  const calls = `${stepsPath}.calls.jsonl`;
  for (let i = 0; i < 200 && !existsSync(calls); i++) await new Promise((res) => setTimeout(res, 50));
  await new Promise((res) => setTimeout(res, 700)); // session 1 is done; the slow check runs
  jig.kill('SIGTERM');
  assert.equal(await new Promise((res) => jig.on('exit', res)), 1);
  assert.equal(readFileSync(calls, 'utf8').trim().split('\n').length, 1);
  const runs = join(dir, '.git/jig/runs');
  const report = JSON.parse(readFileSync(join(runs, readdirSync(runs).find((f) => f.endsWith('.json'))), 'utf8'));
  assert.equal(report.stop, 'interrupted');
  assert.equal(report.spent, 1, 'no session charged after the signal');
});

test('a plan already passing every check spends nothing', () => {
  const { dir } = repo();
  const r = run(dir, [S1, S2]);
  assert.equal(r.status, 0);
  const again = run(dir, [S1]);
  assert.equal(again.status, 0);
  assert.equal(again.calls.length, 0);
  assert.equal(again.report.stop, 'shipped');
});
