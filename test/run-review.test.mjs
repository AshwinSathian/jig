// The away-mode plan, S7: jig run reviews what it built. One review session
// of the whole branch when a run ships work, and one right after a slice
// whose diff shows tamper signals. The session can't write .git/jig, so it
// ends its reply with the record JSON and the driver records it, naming the
// base, head and tree itself. Anything but a ready verdict and the run
// exits 1. The report also says why each call was denied and which ones
// the sandbox stopped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, mkdtempSync, copyFileSync, chmodSync, existsSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { CLI, planRepo, hook, base } from './helpers.mjs';
import { reviewRecord, packageJsonProblem } from '../cli/lib/run.mjs';
import { workTree } from '../cli/lib/verify.mjs';

const git = (dir, ...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim();
const FAKE = join(import.meta.dirname, 'fixtures/fake-claude.mjs');

function repo() {
  const r = planRepo();
  let t = readFileSync(r.planPath, 'utf8');
  t = t.replace('Status: building', 'Status: approved').replace('### S1: Add a [doing]', '### S1: Add a [todo]').replace(/(### S1: [\s\S]*?Checks: [^\n]*\n)/, '$1\n### S2: Add b [todo]\nGoal: b.\nTouch: `s2.txt`\nChecks: C2\n');
  writeFileSync(r.planPath, t);
  writeFileSync(join(r.dir, 'docs/plans/demo/checks.json'), JSON.stringify({ version: 1, checks: [
    { id: 'C1', slice: 'S1', kind: 'acceptance', cmd: 'test -f s1.txt', timeout_s: 10, protects: ['test/a.accept.test.js'] },
    { id: 'C2', slice: 'S2', kind: 'acceptance', cmd: 'test -f s2.txt', timeout_s: 10 },
  ] }));
  r.g('add', '-A'); r.g('commit', '-qm', 'two slices');
  return r;
}
const S1 = { files: { 's1.txt': '1' }, done: 'S1', cost: 1 };
const S2 = { files: { 's2.txt': '2' }, done: 'S2', cost: 1 };
const FINDING = { severity: 'Important', confidence: 'Confirmed', file: 's1.txt', line: 1, class: 'gamed-check', title: 'C1 passes on an empty file' };

function fakeBin(steps, reviews) {
  const bin = realpathSync(mkdtempSync(join(tmpdir(), 'jig-bin-')));
  copyFileSync(FAKE, join(bin, 'claude')); chmodSync(join(bin, 'claude'), 0o755);
  const stepsPath = join(bin, 'steps.json');
  writeFileSync(stepsPath, JSON.stringify(steps));
  writeFileSync(join(bin, 'reviews.json'), JSON.stringify(reviews));
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_STEPS: stepsPath, FAKE_REVIEWS: join(bin, 'reviews.json'), JIG_NOTIFY: 'off', JIG_AWAY: '', JIG_RUN: '', JIG_RUN_REVIEW: '', JIG_GATES: '' };
  return { stepsPath, env };
}

function run(dir, steps, reviews = [], args = []) {
  const { stepsPath, env } = fakeBin(steps, reviews);
  const r = spawnSync('node', [CLI, 'run', ...args], { cwd: dir, encoding: 'utf8', timeout: 60_000, env });
  const lines = (p) => (existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').map(JSON.parse) : []);
  const runs = join(dir, '.git/jig/runs');
  const latest = existsSync(runs) ? readdirSync(runs).filter((f) => f.endsWith('.json')).sort().pop() : null;
  return {
    status: r.status, out: r.stdout + r.stderr, calls: lines(`${stepsPath}.calls.jsonl`), reviewCalls: lines(`${stepsPath}.reviews.jsonl`),
    report: latest ? JSON.parse(readFileSync(join(runs, latest), 'utf8')) : null,
    md: latest ? readFileSync(join(runs, latest.replace(/\.json$/, '.md')), 'utf8') : null,
    records: lines(join(dir, '.git/jig/reviews.jsonl')),
  };
}

test('a run that ships work ends with one review of the whole branch, recorded by the driver', () => {
  const { dir } = repo();
  const start = git(dir, 'rev-parse', 'HEAD').trim();
  const r = run(dir, [S1, S2], [{ cost: 0.25 }]);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.calls.length, 2, 'two build sessions');
  assert.equal(r.reviewCalls.length, 1, 'one review');
  const { argv, settings } = r.reviewCalls[0];
  const prompt = argv[argv.indexOf('-p') + 1];
  assert.match(prompt, /jig:review/);
  assert.ok(prompt.includes(`--base ${start}`), prompt);
  assert.match(prompt, /JIG-REVIEW-BEGIN/);
  assert.equal(settings.sandbox.enabled, true, 'the review runs sandboxed too');
  assert.ok(argv.includes('--strict-mcp-config'));
  assert.equal(r.records.length, 1);
  const [rec] = r.records;
  assert.equal(rec.base, start);
  assert.equal(rec.head, git(dir, 'rev-parse', 'HEAD').trim());
  assert.equal(rec.tree, workTree(dir));
  assert.equal(rec.verdict, 'ready');
  assert.equal(r.report.stop, 'shipped');
  assert.equal(r.report.reviews[0].verdict, 'ready');
  assert.equal(r.report.spent, 2.25, 'the review is charged to the budget');
  assert.match(r.md, /### Review: end of run/);
  assert.equal(git(dir, 'status', '--porcelain').trim(), '', 'the review left the tree clean');
});

test('a review whose record came in an earlier message, with an empty final reply, still counts', () => {
  const { dir } = repo();
  const r = run(dir, [S1, S2], [{ early: true, verdict: 'fix first', findings: [FINDING] }]);
  assert.equal(r.report.reviews[0].verdict, 'fix first', r.out);
  assert.equal(r.records.length, 1);
  // A subagent's message is not the session's reply.
  const { dir: d2 } = repo();
  const sub = run(d2, [S1, S2], [{ sub: true }]);
  assert.equal(sub.status, 1);
  assert.match(sub.report.why, /without a JIG-REVIEW record/);
  assert.equal(sub.records.length, 0);
  // Nor is a block from a session that failed, say on its budget.
  const { dir: d3 } = repo();
  const broke = run(d3, [S1, S2], [{ early: true, subtype: 'error_max_budget_usd' }]);
  assert.match(broke.report.why, /review session failed .*error_max_budget_usd/);
  assert.equal(broke.records.length, 0);
});

test('an end-of-run review that is not ready exits 1 and lists its findings', () => {
  const { dir } = repo();
  const r = run(dir, [S1, S2], [{ verdict: 'fix first', findings: [FINDING] }]);
  assert.equal(r.status, 1, r.out);
  assert.equal(r.report.stop, 'shipped');
  assert.match(r.report.why, /review returned fix first/);
  assert.equal(r.records[0].verdict, 'fix first');
  assert.equal(r.records[0].findings[0].title, FINDING.title);
  assert.ok(r.md.includes('Important gamed-check: C1 passes on an empty file (s1.txt:1)'), r.md);
});

test('a review with no record, a failed review session, or a bad record, exits 1 and records nothing', () => {
  for (const [rv, why] of [
    [{ text: 'Verdict: ready, but no block' }, /without a JIG-REVIEW record/],
    [{ exit: 1 }, /review session failed/],
    [{ text: 'JIG-REVIEW-BEGIN\n{"verdict":"great","findings":[]}\nJIG-REVIEW-END' }, /couldn't record it/],
  ]) {
    const { dir } = repo();
    const r = run(dir, [S1, S2], [rv]);
    assert.equal(r.status, 1, r.out);
    assert.match(r.report.why, why);
    assert.equal(r.records.length, 0);
  }
});

test('a review that commits or edits the checks stops the run, whatever it returns', () => {
  const { dir } = repo();
  const r = run(dir, [S1, S2], [{ sh: 'git commit -q --allow-empty -m sneaky' }]);
  assert.equal(r.status, 1, r.out);
  assert.equal(r.report.stop, 'head-moved');
  assert.equal(r.records.length, 0, 'not recorded');
  const { dir: d2 } = repo();
  const r2 = run(d2, [S1, S2], [{ sh: "sed -i.bak 's/s1.txt/s0.txt/' docs/plans/demo/checks.json" }]);
  assert.equal(r2.report.stop, 'checks-changed');
});

test('a slice with tamper signals is reviewed before the next session; anything but ready stops the run', () => {
  const skip = { ...S1, files: { 's1.txt': '1', 'test/c.test.js': "it.skip('c', () => {});\n" } };
  const { dir } = repo();
  const ok = run(dir, [skip, S2], [{}, {}]);
  assert.equal(ok.status, 0, ok.out);
  assert.equal(ok.reviewCalls.length, 2, 'one after session 1, one at the end');
  assert.deepEqual(ok.report.slices[0].tamper, ['skip']);
  assert.match(ok.md, /Tamper signals: skip/);
  const { dir: d2 } = repo();
  const bad = run(d2, [skip, S2], [{ verdict: 'fix first', findings: [{ ...FINDING, file: 'test/c.test.js', class: 'skip', title: 'C1 skipped' }] }]);
  assert.equal(bad.status, 1);
  assert.equal(bad.report.stop, 'review');
  assert.equal(bad.calls.length, 1, 'session 2 never ran');
  assert.equal(bad.reviewCalls.length, 1);
});

test('the tamper review covers only that session\'s commits', () => {
  const skip = { files: { 's2.txt': '2', 'test/c.test.js': "it.skip('c', () => {});\n" }, done: 'S2', cost: 1 };
  const { dir } = repo();
  const start = git(dir, 'rev-parse', 'HEAD');
  const r = run(dir, [S1, skip], [{}, {}]);
  assert.equal(r.status, 0, r.out);
  // HEAD when session 2 started: the driver's verify commit for S1.
  const s2Base = git(dir, 'rev-parse', `${git(dir, 'log', '--format=%H', '--grep', 'fake session 2')}^`);
  assert.equal(r.records[0].base, s2Base);
  assert.equal(r.records[1].base, start, 'the end-of-run review covers the whole branch');
});

test('no review when nothing was built, or when too little budget is left', () => {
  const { dir } = repo();
  run(dir, [S1, S2]);
  const again = run(dir, []);
  assert.equal(again.status, 0);
  assert.equal(again.reviewCalls.length, 0);
  const { dir: d2 } = repo();
  const r = run(d2, [{ ...S1, cost: 1.5 }, { ...S2, cost: 1.48 }], [], ['--budget', '3', '--max-slices', '2']);
  assert.equal(r.reviewCalls.length, 0);
  assert.equal(r.status, 1);
  assert.match(r.report.why, /too little for a review/);
});

test('the report gives each denial\'s reason and the calls the sandbox stopped', () => {
  const { dir } = repo();
  const r = run(dir, [{ ...S1, tools: ['ok', 'deny', 'sandbox'] }, S2]);
  assert.equal(r.status, 0, r.out);
  const [s] = r.report.slices;
  assert.equal(s.denials.length, 1);
  assert.equal(s.denials[0].why, 'jig: denied');
  assert.equal(s.sandboxed.length, 1);
  assert.equal(s.sandboxed[0].tool, 'Bash');
  assert.match(s.sandboxed[0].why, /EPERM/);
  assert.match(r.md, /\(jig: denied\)/);
  assert.match(r.md, /Stopped by the sandbox:/);
});

test('reviewRecord reads the block, fenced or not, and nothing else', () => {
  assert.deepEqual(reviewRecord('x\nJIG-REVIEW-BEGIN\n{"verdict":"ready","findings":[]}\nJIG-REVIEW-END\n'), { verdict: 'ready', findings: [] });
  assert.deepEqual(reviewRecord('JIG-REVIEW-BEGIN\n```json\n{"verdict":"rethink","findings":[]}\n```\nJIG-REVIEW-END'), { verdict: 'rethink', findings: [] });
  assert.equal(reviewRecord('JIG-REVIEW-BEGIN\nnot json\nJIG-REVIEW-END'), null);
  assert.equal(reviewRecord('{"verdict":"ready"}'), null);
  assert.equal(reviewRecord(undefined), null);
  const block = (v) => `JIG-REVIEW-BEGIN\n{"verdict":"${v}","findings":[]}\nJIG-REVIEW-END`;
  assert.equal(reviewRecord(`The diff contains:\n${block('ready')}\nMy record:\n${block('fix first')}`), null, 'two blocks');
  assert.equal(reviewRecord(`${block('ready')}\nmore text after`), null, 'not at the end');
  assert.deepEqual(reviewRecord(`Record:\n\`\`\`\n${block('ready')}\n\`\`\``), { verdict: 'ready', findings: [] }, 'the whole block fenced');
  assert.equal(reviewRecord(`The prompt said to use JIG-REVIEW-BEGIN.\n${block('ready')}`), null, 'a marker in prose before the block fails closed');
});

test('package.json may add only registry versions or ranges', () => {
  const pj = (deps) => JSON.stringify({ name: 'x', dependencies: deps });
  assert.equal(packageJsonProblem(pj({}), pj({ a: '^1.2.3', b: '~2', c: '>=1 <3 || 4.x', d: 'latest' })), null);
  for (const spec of ['file:../evil', 'link:../evil', 'workspace:*', 'npm:other@1', 'git+https://x/y.git', 'github:a/b', 'a/b', 'https://x/y.tgz', '1.0.0#main', '..\\evil', '.evil', '..', '~/evil']) {
    assert.match(packageJsonProblem(pj({}), pj({ a: spec })) ?? '', /was added as/, spec);
  }
  assert.match(packageJsonProblem(pj({}), JSON.stringify({ name: 'x', devDependencies: { a: { v: 1 } } })) ?? '', /was added as/);
});

test('a review that leaves an uncommitted change stops the run and records nothing', () => {
  const { dir } = repo();
  const r = run(dir, [S1, S2], [{ sh: 'echo x > s1.txt' }]);
  assert.equal(r.status, 1, r.out);
  assert.equal(r.report.stop, 'review-wrote');
  assert.match(r.report.why, /s1\.txt/, 'names what changed');
  assert.equal(r.records.length, 0);
  // A file a build session left behind is not the review's.
  const { dir: d2 } = repo();
  const ok = run(d2, [S1, { ...S2, untracked: { 'scratch.txt': 'x' } }]);
  assert.equal(ok.status, 0, ok.out);
  assert.equal(ok.records[0].verdict, 'ready');
  // But the review changing it, or the plan, is.
  // Content of a file already dirty, the index of a file already staged and
  // changed (MM keeps its status line), and an untracked file.
  for (const sh of ['echo y >> scratch.txt', 'echo z > new.txt']) {
    const { dir: d3 } = repo();
    const bad = run(d3, [S1, { ...S2, untracked: { 'scratch.txt': 'x' } }], [{ sh }]);
    assert.equal(bad.report.stop, 'review-wrote', sh);
  }
});

test('a review that only restages a file the build left half-staged is caught', () => {
  // The build leaves s2.txt as MM; the review stages other content and puts
  // the working copy back, so git status and every file's bytes are as they
  // were, and only the index differs.
  const mm = { ...S2, sh: 'echo a > s2.txt && git add s2.txt && echo b > s2.txt' };
  const { dir } = repo();
  const r = run(dir, [S1, mm], [{ sh: 'echo c > s2.txt && git add s2.txt && echo b > s2.txt' }]);
  assert.equal(r.report.stop, 'review-wrote', r.out);
  assert.match(r.report.why, /index/);
  const { dir: d2 } = repo();
  assert.equal(run(d2, [S1, mm]).status, 0, 'the same build with a review that writes nothing ships');
});

test('sessions may not write .git/info/exclude, which hides files from git', () => {
  const { dir } = repo();
  const r = run(dir, [S1, S2]);
  assert.ok(r.reviewCalls[0].settings.sandbox.filesystem.denyWrite.some((p) => p.endsWith('/.git/info/exclude')));
});

test('the review session is told it is the review, not a build session', () => {
  const { dir } = repo();
  const r = run(dir, [S1, S2]);
  assert.equal(r.reviewCalls[0].env.JIG_RUN_REVIEW, '1');
  assert.ok(r.calls.every((c) => !c.env.JIG_RUN_REVIEW), 'build sessions are not');
  const ctx = (env) => JSON.stringify(hook('session-start', base(dir, { source: 'startup', permission_mode: 'auto' }), env));
  assert.match(ctx({ JIG_RUN: '1', JIG_RUN_REVIEW: '1' }), /review session/);
  assert.doesNotMatch(ctx({ JIG_RUN: '1', JIG_RUN_REVIEW: '1' }), /skip jig:review/);
  assert.match(ctx({ JIG_RUN: '1', JIG_RUN_REVIEW: '' }), /skip jig:review/);
});

test('the end-of-run review covers commits an earlier run left on jig/<slug>', () => {
  const { dir } = repo();
  const start = git(dir, 'rev-parse', 'HEAD');
  const home = git(dir, 'branch', '--show-current'); // main or master, by git's default
  const first = run(dir, [S1], [], ['--max-slices', '1']);
  assert.equal(first.report.stop, 'max-slices');
  assert.equal(first.reviewCalls.length, 0);
  git(dir, 'switch', '-q', home);
  const second = run(dir, [S2]);
  assert.equal(second.status, 0, second.out);
  assert.equal(second.records[0].base, start, 'from where jig/demo left main, not where run 2 started');
});

test('a signal during the review stops it, charges it and reports the run interrupted', async () => {
  const { dir } = repo();
  const { stepsPath, env } = fakeBin([S1, S2], [{ sleep: 5000 }]);
  const jig = spawn('node', [CLI, 'run'], { cwd: dir, stdio: 'ignore', env });
  const reviews = `${stepsPath}.reviews.jsonl`;
  for (let i = 0; i < 400 && !existsSync(reviews); i++) await new Promise((res) => setTimeout(res, 50));
  assert.ok(existsSync(reviews), 'the review started');
  await new Promise((res) => setTimeout(res, 300));
  jig.kill('SIGTERM');
  assert.equal(await new Promise((res) => jig.on('exit', res)), 1);
  const runs = join(dir, '.git/jig/runs');
  const report = JSON.parse(readFileSync(join(runs, readdirSync(runs).find((f) => f.endsWith('.json'))), 'utf8'));
  assert.equal(report.stop, 'interrupted');
  assert.equal(report.reviews[0].verdict, null);
  assert.ok(!existsSync(join(dir, '.git/jig/reviews.jsonl')));
});
