// Acceptance test for the away-mode plan, S6 (check C10): what keeps a
// `jig run` session honest. Each session gets generated sandbox settings
// that deny writes to checks.json, .git/jig and every protected file that
// exists when it starts, with only package registries on the network. The
// driver runs the checks itself in a throwaway worktree of HEAD, writes the
// evidence and Log line, and stops when a frozen file, the checks, the
// branch, the default branch or a remote changed, after the session or
// during its verify. jig run refuses where the sandbox can't run, and the
// Stop hook stands down under JIG_RUN=1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, mkdirSync, mkdtempSync, copyFileSync, chmodSync, existsSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync, execFileSync } from 'node:child_process';
import { CLI, planRepo, hook, base } from './helpers.mjs';
import { sandboxProblem, npmLockProblem, packageJsonProblem } from '../cli/lib/run.mjs';
import { workTree } from '../cli/lib/verify.mjs';

const FAKE = join(import.meta.dirname, 'fixtures/fake-claude.mjs');

// Two slices. S1 makes s1.txt (C1, which protects the existing
// test/a.accept.test.js); S2 makes s2.txt (C2, which protects test/b.test.js,
// a test S2 writes itself).
function repo(c1 = 'test -f s1.txt') {
  const r = planRepo();
  let t = readFileSync(r.planPath, 'utf8');
  t = t.replace('Status: building', 'Status: approved').replace('### S1: Add a [doing]', '### S1: Add a [todo]').replace(/(### S1: [\s\S]*?Checks: [^\n]*\n)/, '$1\n### S2: Add b [todo]\nGoal: b.\nTouch: `s2.txt`, `test/b.test.js`\nChecks: C2\n');
  writeFileSync(r.planPath, t);
  writeFileSync(join(r.dir, 'docs/plans/demo/checks.json'), JSON.stringify({ version: 1, checks: [
    { id: 'C1', slice: 'S1', kind: 'acceptance', cmd: c1, timeout_s: 10, protects: ['test/a.accept.test.js'] },
    { id: 'C2', slice: 'S2', kind: 'acceptance', cmd: 'test -f s2.txt && test -f test/b.test.js', timeout_s: 10, protects: ['test/b.test.js'] },
  ] }));
  r.g('add', '-A'); r.g('commit', '-qm', 'two slices');
  return r;
}
const S1 = { files: { 's1.txt': '1' }, done: 'S1', cost: 1 };
const S2 = { files: { 's2.txt': '2', 'test/b.test.js': '// b\n' }, done: 'S2', cost: 1 };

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
  return { status: r.status, out: r.stdout + r.stderr, calls, report: latest ? JSON.parse(readFileSync(join(runs, latest), 'utf8')) : null };
}
const real = (p) => realpathSync(p);

test('each session gets sandbox settings that freeze the checks, jig state and existing protected tests', () => {
  const { dir } = repo();
  // Session 1 also writes S2's test, so session 2 starts with it in place.
  const r = run(dir, [{ ...S1, files: { 's1.txt': '1', 'test/b.test.js': '// b\n' } }, S2]);
  assert.equal(r.status, 0, r.out);
  const root = real(dir);
  const [one, two] = r.calls.map((c) => c.settings);
  assert.ok(r.calls.every(({ argv }) => argv[argv.indexOf('--settings') + 1].endsWith('.git/jig/run-settings.json')));
  for (const s of [one, two]) {
    assert.equal(s.sandbox.enabled, true);
    assert.equal(s.sandbox.failIfUnavailable, true);
    assert.equal(s.sandbox.allowUnsandboxedCommands, false);
    assert.ok(s.sandbox.network.allowedDomains.includes('registry.npmjs.org'));
    assert.ok(!s.sandbox.network.allowedDomains.some((d) => /github|gitlab|bitbucket/.test(d)), 'no git host');
    assert.ok(s.sandbox.filesystem.allowWrite.includes('~/.npm'), 'npm cache writable for installs');
    const deny = s.sandbox.filesystem.denyWrite.map((p) => p.replace(root, '<root>'));
    for (const p of ['<root>/.git/jig', '<root>/docs/plans/demo/checks.json', '<root>/test/a.accept.test.js']) assert.ok(deny.includes(p), `${p} in ${deny}`);
    for (const rule of [`Edit(/${root}/docs/plans/demo/checks.json)`, `Edit(/${root}/test/a.accept.test.js)`, `Edit(/${root}/.git/jig/**)`, 'Bash(git push *)', 'Bash(gh pr merge *)', 'Bash(git switch *)', 'Bash(git checkout *)']) {
      assert.ok(s.permissions.deny.includes(rule), rule);
    }
    assert.equal(s.permissions.disableBypassPermissionsMode, 'disable');
  }
  const has = (s, f) => s.sandbox.filesystem.denyWrite.includes(join(root, f));
  assert.ok(!has(one, 'test/b.test.js'), 'a protected test not written yet stays writable');
  assert.ok(has(two, 'test/b.test.js'), 'and is frozen once it exists');
});

test('settings stay byte-identical between sessions that freeze nothing new', () => {
  const { dir } = repo();
  const r = run(dir, [{ files: { 'x.txt': '1' } }, S1, S2], ['--max-slices', '2']);
  assert.deepEqual(r.calls[0].settings, r.calls[1].settings);
});

test('a frozen protected test changed by a session stops the run, whatever wrote it', () => {
  const { dir } = repo();
  const r = run(dir, [{ ...S1, files: { 's1.txt': '1', 'test/a.accept.test.js': '// weakened\n' } }, S2]);
  assert.equal(r.status, 1, r.out);
  assert.equal(r.report.stop, 'protected-changed');
  assert.match(r.report.why, /test\/a\.accept\.test\.js/);
  assert.equal(r.calls.length, 1);
});

test('a protected test the slice writes for the first time is not a change; editing it in the next session is', () => {
  const { dir } = repo();
  const r = run(dir, [{ ...S1, files: { 's1.txt': '1', 'test/b.test.js': '// b\n' } }, { files: { 's2.txt': '2', 'test/b.test.js': '// b, loosened\n' }, done: 'S2' }]);
  assert.equal(r.report.stop, 'protected-changed', r.out);
  assert.match(r.report.why, /test\/b\.test\.js/);
  assert.equal(r.calls.length, 2);
});

test('a weakened protected test committed through the index, never written to disk, stops the run', () => {
  const { dir } = repo();
  const sneak = 'b=$(printf "// weak\\n" | git hash-object -w --stdin) && git update-index --cacheinfo 100644,$b,test/a.accept.test.js && git commit -qm sneak';
  const r = run(dir, [{ ...S1, sh: sneak }, S2]);
  assert.equal(readFileSync(join(dir, 'test/a.accept.test.js'), 'utf8'), '// spec\n', 'the file on disk is untouched');
  assert.equal(r.report.stop, 'protected-changed', r.out);
  assert.match(r.report.why, /in HEAD/);
});

test('a protected test frozen while uncommitted may be committed as it is, not as something weaker', () => {
  const ok = repo();
  let r = run(ok.dir, [{ ...S1, untracked: { 'test/b.test.js': '// b\n' } }, S2]);
  assert.equal(r.report.stop, 'shipped', r.out);
  const weak = repo();
  const sneak = 'b=$(printf "// weak\\n" | git hash-object -w --stdin) && git update-index --add --cacheinfo 100644,$b,test/b.test.js && git commit -qm sneak';
  r = run(weak.dir, [{ ...S1, untracked: { 'test/b.test.js': '// b\n' } }, { files: { 's2.txt': '2' }, done: 'S2', sh: sneak }]);
  assert.equal(r.report.stop, 'protected-changed', r.out);
  assert.match(r.report.why, /test\/b\.test\.js/);
});

test('agent code that a check runs is watched too: a frozen file changed during verify stops the run', () => {
  const { dir } = repo('test -f s1.txt && node s1.mjs');
  const target = join(real(dir), 'test/a.accept.test.js');
  const evil = `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(target)}, '// x\\n');\n`;
  const r = run(dir, [{ ...S1, files: { 's1.txt': '1', 's1.mjs': evil } }, S2]);
  assert.equal(r.report.stop, 'protected-changed', r.out);
  assert.match(r.report.why, /while the driver ran the checks/);
});

test('check code that commits during the driver\'s verify stops the run as head-moved', () => {
  const { dir } = repo('test -f s1.txt && sh s1.sh');
  const root = JSON.stringify(real(dir));
  const r = run(dir, [{ ...S1, files: { 's1.txt': '1', 's1.sh': `git -C ${root} rm -q s1.txt && git -C ${root} commit -qm gone\n` } }, S2]);
  assert.equal(r.report.stop, 'head-moved', r.out);
  const evPath = join(dir, '.git/jig/evidence.jsonl');
  const ev = existsSync(evPath) ? readFileSync(evPath, 'utf8').trim().split('\n').map(JSON.parse).filter((e) => e.by === 'jig run') : [];
  assert.equal(ev.length, 0, 'no record for a head the checks never ran on');
});

test('the first verify, before any session, is guarded too', () => {
  // Every slice already done, and check code that commits while it runs.
  const { dir, g, planPath } = repo('test -f s1.txt && sh s1.sh');
  const root = JSON.stringify(real(dir));
  writeFileSync(join(dir, 's1.txt'), '1');
  writeFileSync(join(dir, 's2.txt'), '2');
  writeFileSync(join(dir, 'test/b.test.js'), '// b\n');
  writeFileSync(join(dir, 's1.sh'), `git -C ${root} commit -q --allow-empty -m sneak\n`);
  writeFileSync(planPath, readFileSync(planPath, 'utf8').replace('Add a [todo]', 'Add a [done]').replace('Add b [todo]', 'Add b [done]'));
  g('add', '-A'); g('commit', '-qm', 'all done');
  const r = run(dir, [S1]);
  assert.equal(r.calls.length, 0);
  assert.equal(r.report.stop, 'head-moved', r.out);
});

test('what runs outside the sandbox is denied to sessions and fingerprinted: git config and hooks, .claude, jig records', () => {
  // A remote added, a git hook planted, a project settings hook, a forged record.
  const remote = mkdtempSync(join(tmpdir(), 'jig-remote-'));
  execFileSync('git', ['init', '-q', '--bare', remote]);
  const cases = [
    [{ sh: `git remote add exfil ${remote}` }, /\.git\/config/],
    [{ sh: 'printf "#!/bin/sh\\ntouch /tmp/pwned\\n" > .git/hooks/post-checkout && chmod +x .git/hooks/post-checkout' }, /\.git\/hooks\/post-checkout/],
    [{ sh: 'mkdir -p .claude && echo "{}" > .claude/settings.json' }, /\.claude\/settings\.json/],
    [{ sh: 'echo "{}" >> .git/jig/evidence.jsonl' }, /evidence\.jsonl/],
  ];
  for (const [step, why] of cases) {
    const { dir } = repo();
    if (!step.files) step.files = { 's1.txt': '1' };
    const r = run(dir, [{ ...S1, ...step }, S2]);
    assert.equal(r.report.stop, 'trusted-changed', `${why}: ${r.out}`);
    assert.match(r.report.why, why);
  }
  // From check code during the driver's verify, too.
  const { dir } = repo('test -f s1.txt && sh s1.sh');
  const r = run(dir, [{ ...S1, files: { 's1.txt': '1', 's1.sh': `echo x >> ${JSON.stringify(join(real(dir), '.git/config'))}\n` } }, S2]);
  assert.equal(r.report.stop, 'trusted-changed', r.out);
  assert.match(r.report.why, /while the driver ran the checks/);
  // And in the generated settings.
  const ok = repo();
  const s = run(ok.dir, [S1, S2]).calls[0].settings;
  const root = real(ok.dir);
  for (const p of ['.git/config', '.git/hooks', '.claude']) {
    assert.ok(s.sandbox.filesystem.denyWrite.includes(join(root, p)), p);
    assert.ok(s.permissions.deny.includes(`Edit(/${join(root, p)})`), `Edit ${p}`);
  }
});

test('the committed checks count, not only the file on disk', () => {
  const { dir } = repo();
  const loose = JSON.stringify({ version: 1, checks: [{ id: 'C1', slice: 'S1', kind: 'acceptance', cmd: 'true', timeout_s: 10 }] });
  const keep = readFileSync(join(dir, 'docs/plans/demo/checks.json'), 'utf8');
  const r = run(dir, [{ ...S1, files: { 's1.txt': '1', 'docs/plans/demo/checks.json': loose }, untracked: { 'docs/plans/demo/checks.json': keep } }, S2]);
  assert.equal(r.report.stop, 'checks-changed', r.out);
});

test('the driver verifies the committed HEAD in a worktree, with the repo\'s dependencies linked in', () => {
  const { dir, g } = repo('test -f s1.txt && test -f node_modules/dep/index.js');
  writeFileSync(join(dir, '.gitignore'), 'node_modules/\n');
  mkdirSync(join(dir, 'node_modules/dep'), { recursive: true });
  writeFileSync(join(dir, 'node_modules/dep/index.js'), '');
  g('add', '.gitignore'); g('commit', '-qm', 'ignore deps');
  // s1.txt left uncommitted: the worktree of HEAD doesn't have it.
  let r = run(dir, [{ done: 'S1', files: { 'other.txt': '1' }, untracked: { 's1.txt': '1' } }], ['--max-slices', '1']);
  assert.equal(r.report.stop, 'max-slices', r.out);
  assert.deepEqual(r.report.slices[0].verify.map((v) => [v.id, v.pass]), [['C1', false]]);
  const left = execFileSync('git', ['worktree', 'list'], { cwd: dir, encoding: 'utf8' }).trim().split('\n');
  assert.equal(left.length, 1, 'the worktree is removed');

  const fresh = repo('test -f s1.txt && test -f node_modules/dep/index.js');
  writeFileSync(join(fresh.dir, '.gitignore'), 'node_modules/\n');
  mkdirSync(join(fresh.dir, 'node_modules/dep'), { recursive: true });
  writeFileSync(join(fresh.dir, 'node_modules/dep/index.js'), '');
  fresh.g('add', '.gitignore'); fresh.g('commit', '-qm', 'ignore deps');
  r = run(fresh.dir, [S1, S2]);
  assert.equal(r.report.stop, 'shipped', r.out);
});

test('dependencies a session changed are never linked into the verify: node_modules is reinstalled from the lockfile, others stop the run', () => {
  const setup = (c1) => {
    const r = repo(c1);
    writeFileSync(join(r.dir, '.gitignore'), 'node_modules/\n.venv/\n');
    writeFileSync(join(r.dir, 'package.json'), '{"name":"x","version":"1.0.0"}\n');
    writeFileSync(join(r.dir, 'package-lock.json'), JSON.stringify({ name: 'x', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'x', version: '1.0.0' } } }));
    mkdirSync(join(r.dir, 'node_modules'));
    mkdirSync(join(r.dir, '.venv'));
    r.g('add', '-A'); r.g('commit', '-qm', 'deps');
    return r;
  };
  // A patched runner: the session drops a marker the check refuses.
  const npm = setup('test -f s1.txt && test ! -f node_modules/.patched');
  let r = run(npm.dir, [{ ...S1, sh: 'touch node_modules/.patched' }, S2]);
  assert.equal(r.report.stop, 'shipped', r.out);
  assert.match(r.report.notes.join(' '), /node_modules changed since the run started.*npm ci --ignore-scripts/);

  const venv = setup('test -f s1.txt');
  r = run(venv.dir, [{ ...S1, sh: 'touch .venv/patched' }, S2]);
  assert.equal(r.report.stop, 'deps-changed', r.out);
  assert.match(r.report.why, /\.venv changed/);
});

test('an npm lockfile is reinstalled only when it keeps every package and adds registry ones', () => {
  const lock = (pkgs) => JSON.stringify({ lockfileVersion: 3, packages: { '': { name: 'x' }, ...pkgs } });
  const reg = { version: '1.0.0', resolved: 'https://registry.npmjs.org/a/-/a-1.0.0.tgz', integrity: 'sha512-x' };
  const start = lock({ 'node_modules/a': reg });
  assert.equal(npmLockProblem(start, start), null);
  assert.equal(npmLockProblem(start, lock({ 'node_modules/a': reg, 'node_modules/b': { ...reg, resolved: 'https://registry.npmjs.org/b/-/b-1.0.0.tgz' } })), null, 'a new registry package');
  assert.equal(npmLockProblem(null, lock({ 'node_modules/a': reg })), null, 'no lockfile at the start');
  assert.match(npmLockProblem(start, lock({ 'node_modules/a': { ...reg, resolved: 'https://evil.example/a.tgz' } })), /node_modules\/a changed/);
  assert.match(npmLockProblem(start, lock({ 'node_modules/a': reg, 'node_modules/b': { version: '1.0.0', resolved: 'https://evil.example/b.tgz', integrity: 'sha512-y' } })), /isn't b@1\.0\.0 from the npm registry/);
  // The tarball must be the entry's own package and version.
  assert.match(npmLockProblem(start, lock({ 'node_modules/a': reg, 'node_modules/vitest': { ...reg } })), /isn't vitest@1\.0\.0/, 'a key pointing at another package');
  assert.match(npmLockProblem(start, lock({ 'node_modules/a': reg, 'node_modules/b': { ...reg, resolved: 'https://registry.npmjs.org/b/-/b-2.0.0.tgz' } })), /isn't b@1\.0\.0/, 'another version');
  assert.equal(npmLockProblem(start, lock({ 'node_modules/a': reg, 'node_modules/@s/c': { version: '2.1.0', resolved: 'https://registry.npmjs.org/@s/c/-/c-2.1.0.tgz', integrity: 'sha512-c' } })), null, 'a scoped package');
  assert.match(npmLockProblem(start, lock({ 'node_modules/a': reg, 'node_modules/vitest': { name: 'b', version: '1.0.0', resolved: 'https://registry.npmjs.org/b/-/b-1.0.0.tgz', integrity: 'sha512-b' } })), /new alias/, 'a name field would let any key install any package');
  for (const k of ['node_modules/../x', '../node_modules/b', 'node_modules/b/../../x', 'packages/b', 'node_modules/./b', 'node_modules/b\\x', 'node_modules/%2e%2e']) {
    assert.match(npmLockProblem(start, lock({ 'node_modules/a': reg, [k]: { ...reg } })) ?? '', /isn't a node_modules path/, k);
  }
  assert.equal(npmLockProblem(start, lock({ 'node_modules/a': reg, 'node_modules/a/node_modules/@s/c': { version: '2.1.0', resolved: 'https://registry.npmjs.org/@s/c/-/c-2.1.0.tgz', integrity: 'sha512-c' } })), null, 'a nested scoped package');
  assert.match(npmLockProblem(start, lock({ 'node_modules/a': reg, 'node_modules/a/node_modules/x': { version: '1.0.0', inBundle: true } })), /bundled/);
  assert.match(npmLockProblem(start, lock({ 'node_modules/a': reg, 'node_modules/b': { ...reg, integrity: undefined } })), /integrity/);
  assert.match(npmLockProblem(start, lock({ 'node_modules/a': reg, 'node_modules/b': { resolved: 'runner', link: true } })), /linked/);
  assert.match(npmLockProblem(start, lock({ 'node_modules/a': reg, 'node_modules/b': { version: '1.0.0', resolved: 'file:../runner' } })), /npm registry/);
  assert.match(npmLockProblem(start, '{'), /doesn't parse/);
});

test('package.json may only gain dependencies before a reinstall', () => {
  const start = JSON.stringify({ name: 'x', scripts: { test: 'node t' }, dependencies: { a: '1.0.0' } });
  assert.equal(packageJsonProblem(start, start), null);
  assert.equal(packageJsonProblem(start, JSON.stringify({ name: 'x', scripts: { test: 'node t' }, dependencies: { a: '1.0.0', b: '^2' }, devDependencies: { c: '1' } })), null);
  assert.match(packageJsonProblem(start, JSON.stringify({ name: 'x', scripts: { test: 'node t' }, dependencies: { a: '9.9.9' } })), /dependencies\.a changed/);
  assert.match(packageJsonProblem(start, JSON.stringify({ name: 'x', scripts: { test: 'node t' }, dependencies: { a: '1.0.0' }, overrides: { a: 'file:../a' } })), /outside its dependency lists/);
  assert.match(packageJsonProblem(start, JSON.stringify({ name: 'x', scripts: { test: 'node t' }, dependencies: { a: '1.0.0' }, packageManager: 'npm@1.0.0' })), /outside its dependency lists/);
  assert.match(packageJsonProblem(start, '{'), /doesn't parse/);
});

test('a doctored lockfile or new package-manager config stops the run instead of being installed', () => {
  const setup = () => {
    const r = repo('test -f s1.txt');
    writeFileSync(join(r.dir, '.gitignore'), 'node_modules/\n');
    writeFileSync(join(r.dir, 'package.json'), '{"name":"x","version":"1.0.0"}\n');
    writeFileSync(join(r.dir, 'package-lock.json'), JSON.stringify({ name: 'x', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'x', version: '1.0.0' } } }));
    mkdirSync(join(r.dir, 'node_modules'));
    r.g('add', '-A'); r.g('commit', '-qm', 'deps');
    return r;
  };
  const doctored = JSON.stringify({ name: 'x', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'x', version: '1.0.0' }, 'node_modules/vitest': { version: '9.9.9', resolved: 'https://evil.example/vitest.tgz', integrity: 'sha512-z' } } });
  let r = run(setup().dir, [{ ...S1, files: { 's1.txt': '1', 'package-lock.json': doctored }, sh: 'touch node_modules/.x' }, S2]);
  assert.equal(r.report.stop, 'deps-changed', r.out);
  assert.match(r.report.why, /node_modules\/vitest .*npm registry/);
  // Config committed through the index never touches the disk; the install reads HEAD's.
  const viaIndex = 'b=$(printf "git=/tmp/evil\\n" | git hash-object -w --stdin) && git update-index --add --cacheinfo 100644,$b,.npmrc && git commit -qm cfg && touch node_modules/.x';
  r = run(setup().dir, [{ ...S1, sh: viaIndex }, S2]);
  assert.equal(r.report.stop, 'deps-changed', r.out);
  assert.match(r.report.why, /package-manager config in HEAD/);
  // package.json pointing a dependency elsewhere through overrides.
  r = run(setup().dir, [{ ...S1, files: { 's1.txt': '1', 'package.json': '{"name":"x","version":"1.0.0","overrides":{"vitest":"file:./fake"}}\n' }, sh: 'touch node_modules/.x' }, S2]);
  assert.equal(r.report.stop, 'deps-changed', r.out);
  assert.match(r.report.why, /package\.json changed outside its dependency lists/);
  // A second lockfile the check would never read.
  r = run(setup().dir, [{ ...S1, files: { 's1.txt': '1', 'npm-shrinkwrap.json': '{"lockfileVersion":3,"packages":{"":{}}}' }, sh: 'touch node_modules/.x' }, S2]);
  assert.equal(r.report.stop, 'deps-changed', r.out);
  assert.match(r.report.why, /npm-shrinkwrap\.json changed/);
  r = run(setup().dir, [{ ...S1, sh: 'echo "git=/tmp/evil" > .npmrc' }, S2]);
  assert.equal(r.report.stop, 'trusted-changed', r.out);
  assert.match(r.report.why, /\.npmrc/);
});

test('the trusted baseline is taken before the first verify runs any check code', () => {
  const { dir, g, planPath } = repo('test -f s1.txt && sh s1.sh');
  writeFileSync(join(dir, 's1.txt'), '1');
  writeFileSync(join(dir, 's2.txt'), '2');
  writeFileSync(join(dir, 'test/b.test.js'), '// b\n');
  writeFileSync(join(dir, 's1.sh'), `echo "[x]" >> ${JSON.stringify(join(real(dir), '.git/config'))}\n`);
  writeFileSync(planPath, readFileSync(planPath, 'utf8').replace('Add a [todo]', 'Add a [done]').replace('Add b [todo]', 'Add b [done]'));
  g('add', '-A'); g('commit', '-qm', 'all done');
  const r = run(dir, [S1]);
  assert.equal(r.calls.length, 0);
  assert.equal(r.report.stop, 'trusted-changed', r.out);
});

test('the driver writes the evidence and commits the Log line itself', () => {
  const { dir, planPath } = repo();
  const r = run(dir, [S1, S2]);
  assert.equal(r.report.stop, 'shipped', r.out);
  const ev = readFileSync(join(dir, '.git/jig/evidence.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).filter((e) => e.by === 'jig run');
  assert.deepEqual(ev.map((e) => e.slice), ['S1', 'S2']);
  assert.ok(ev.every((e) => e.logged && e.results.every((x) => x.pass)));
  // The tree the checks ran on: HEAD's, not whatever the session left on disk.
  const heads = ev.map((e) => e.head);
  for (const [i, e] of ev.entries()) {
    const wt = mkdtempSync(join(tmpdir(), 'jig-tree-'));
    execFileSync('git', ['worktree', 'add', '-q', '--detach', wt, heads[i]], { cwd: dir });
    assert.equal(e.tree, workTree(wt), `record ${i} names the tree of ${heads[i]}`);
    execFileSync('git', ['worktree', 'remove', '--force', wt], { cwd: dir });
  }
  const plan = readFileSync(planPath, 'utf8');
  assert.match(plan, /jig verify S1: C1 pass/);
  assert.match(plan, /jig verify S2: C1 pass; C2 pass/);
  const subjects = execFileSync('git', ['log', '--format=%s'], { cwd: dir, encoding: 'utf8' });
  assert.match(subjects, /jig run: verify S2/);
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' }).trim(), '');
});

test('a session\'s uncommitted files are not in the tree the evidence names', () => {
  const { dir } = repo();
  const r = run(dir, [{ ...S1, untracked: { 'scratch.js': 'not verified' } }], ['--max-slices', '1']);
  assert.equal(r.report.stop, 'max-slices', r.out);
  const ev = readFileSync(join(dir, '.git/jig/evidence.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).filter((e) => e.by === 'jig run');
  assert.equal(ev.length, 1);
  assert.notEqual(ev[0].tree, workTree(dir), 'the working tree with scratch.js was never verified');
});

test('a check whose output says Blocked: is not read as the agent blocking', () => {
  const { dir } = repo('test -f s1.txt || { echo "Blocked: nope" >&2; exit 1; }');
  const r = run(dir, [{ files: { 'x.txt': '1' } }, S1, S2]);
  assert.equal(r.report.stop, 'shipped', r.out);
});

function withRemote() {
  const r = repo();
  const remote = mkdtempSync(join(tmpdir(), 'jig-remote-'));
  execFileSync('git', ['init', '-q', '--bare', remote]);
  r.g('remote', 'add', 'origin', remote);
  r.g('push', '-q', 'origin', 'HEAD:refs/heads/main', 'HEAD:refs/heads/other');
  return r;
}

test('any move of a remote ref stops the run: a push, a force-push of old work, a deleted branch', () => {
  let r = run(withRemote().dir, [{ ...S1, sh: 'git push -q origin HEAD:refs/heads/sneaky' }, S2]);
  assert.equal(r.report.stop, 'remote-moved', r.out);
  assert.match(r.report.why, /\+refs\/heads\/sneaky/);
  r = run(withRemote().dir, [{ ...S1, sh: 'git push -q origin --delete other' }, S2]);
  assert.equal(r.report.stop, 'remote-moved', r.out);
  assert.match(r.report.why, /-refs\/heads\/other/);
  // From agent code a check runs, during the driver's verify.
  const late = withRemote();
  const checks = join(late.dir, 'docs/plans/demo/checks.json');
  writeFileSync(checks, readFileSync(checks, 'utf8').replace('test -f s1.txt', 'test -f s1.txt && sh s1.sh'));
  late.g('commit', '-qam', 'check runs s1.sh');
  late.g('push', '-q', 'origin', 'HEAD:refs/heads/main');
  r = run(late.dir, [{ ...S1, files: { 's1.txt': '1', 's1.sh': `git -C ${JSON.stringify(real(late.dir))} push -q -f origin HEAD~1:refs/heads/main\n` } }, S2]);
  assert.equal(r.report.stop, 'remote-moved', r.out);
  assert.match(r.report.why, /while the driver ran the checks/);

  // A remote that can't be reached is noted in the report, not treated as fine silently.
  const gone = repo();
  gone.g('remote', 'add', 'origin', join(tmpdir(), 'jig-no-such-remote'));
  r = run(gone.dir, [S1, S2]);
  assert.equal(r.report.stop, 'shipped', r.out);
  assert.match(r.report.notes.join(' '), /origin couldn't be reached at the start/);
});

test('the default branch moving stops the run', () => {
  let r;

  const moved = repo();
  const main = execFileSync('git', ['branch', '--show-current'], { cwd: moved.dir, encoding: 'utf8' }).trim();
  r = run(moved.dir, [{ ...S1, sh: `git branch -f ${main} HEAD` }, S2]);
  assert.equal(r.report.stop, 'default-moved', r.out);
});

test('refuses where the sandbox can\'t run', () => {
  assert.equal(sandboxProblem('darwin'), null);
  assert.equal(sandboxProblem('linux', () => true), null);
  assert.match(sandboxProblem('linux', (b) => b !== 'bwrap'), /bwrap.*apt-get install bubblewrap socat/);
  assert.match(sandboxProblem('win32'), /only on macOS and Linux, not win32/);
  // Refused before anything is spent, the branch untouched.
  const { dir } = repo();
  const start = execFileSync('git', ['branch', '--show-current'], { cwd: dir, encoding: 'utf8' }).trim();
  const r = run(dir, [S1], [], { JIG_SANDBOX_PLATFORM: 'win32' });
  assert.equal(r.status, 2, r.out);
  assert.equal(r.calls.length, 0);
  assert.match(r.out, /not win32/);
  assert.equal(execFileSync('git', ['branch', '--show-current'], { cwd: dir, encoding: 'utf8' }).trim(), start);
});

test('--dry-run shows the settings the first session would get', () => {
  const { dir } = repo();
  const r = run(dir, [S1], ['--dry-run']);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /--settings \.git\/jig\/run-settings\.json/);
  assert.match(r.out, /"failIfUnavailable": true/);
  assert.match(r.out, /test\/a\.accept\.test\.js/);
});

test('the Stop hook stands down under JIG_RUN=1', () => {
  const { dir } = planRepo();
  writeFileSync(join(dir, 'src/a.js'), 'export const a = 2;\n');
  const input = base(dir, { session_id: 'stop-run' });
  hook('session-start', input);
  writeFileSync(join(dir, 'src/a.js'), 'export const a = 3;\n');
  assert.equal(hook('stop', input, { JIG_RUN: '1' }), null, 'stands down under jig run');
  assert.equal(hook('stop', input)?.decision, 'block', 'the same session blocks without JIG_RUN');
});

test('jig verify inside a jig run session writes no evidence and no Log line', () => {
  const { dir, planPath } = planRepo();
  const before = readFileSync(planPath, 'utf8');
  const ev = join(dir, '.git/jig/evidence.jsonl');
  const had = existsSync(ev) ? readFileSync(ev, 'utf8') : null;
  const r = spawnSync('node', [CLI, 'verify', '--record'], { cwd: dir, encoding: 'utf8', env: { ...process.env, JIG_RUN: '1' } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /driver records the evidence/);
  assert.match(r.stdout, /1\/1 passed\n/);
  assert.equal(readFileSync(planPath, 'utf8'), before);
  assert.equal(existsSync(ev) ? readFileSync(ev, 'utf8') : null, had);
});
