// 2.6.0: the first five minutes. A new plan lints, an unfilled template is
// caught before it is approved, a placeholder never reaches the shell, and
// the CLI says what it didn't understand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLI } from './helpers.mjs';
import { tempRepo } from './verify.test.mjs';

const jig = (dir, ...args) => spawnSync('node', [CLI, ...args], { cwd: dir, encoding: 'utf8' });

test('jig new, then jig lint, exits 0 at every tier', () => {
  for (const tier of ['brief', 'full', 'program']) {
    const { dir } = tempRepo();
    assert.equal(jig(dir, 'new', 'demo', '--tier', tier, '--title', 'Demo').status, 0);
    const r = jig(dir, 'lint');
    assert.equal(r.status, 0, `${tier}: ${r.stdout}`);
    assert.doesNotMatch(r.stdout, /error J11/, tier);
    assert.match(r.stdout, /warning J25/, `${tier}: a draft's placeholders are a warning`);
  }
});

test('an unfilled template past draft is a lint error', () => {
  const { dir } = tempRepo();
  jig(dir, 'new', 'demo', '--tier', 'full', '--title', 'Demo');
  const p = join(dir, 'docs/plans/demo/PLAN.md');
  writeFileSync(p, readFileSync(p, 'utf8').replace('Status: draft', 'Status: building'));
  const r = jig(dir, 'lint');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /error J25 .*<Decision>/);
  assert.match(r.stdout, /error J25 .*checks\.json.*<command>/);
});

test('jig verify never runs a placeholder command', () => {
  const { dir } = tempRepo();
  jig(dir, 'new', 'demo', '--tier', 'full', '--title', 'Demo');
  const r = jig(dir, 'verify', '--plan', 'docs/plans/demo/PLAN.md');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL C1 .*\n\s+<command> is a template placeholder/);
  assert.doesNotMatch(r.stdout + r.stderr, /\/bin\/sh|syntax error/);
});

test('jig status lists drafts and what to do next', () => {
  const { dir } = tempRepo();
  jig(dir, 'new', 'demo', '--title', 'Demo');
  const r = jig(dir, 'status');
  assert.match(r.stdout, /Draft: Demo \(docs\/plans\/demo\/PLAN\.md\)/);
  assert.match(r.stdout, /Status: approved/);
});

test('the CLI rejects what it does not understand', () => {
  const { dir } = tempRepo();
  for (const args of [['lint', '--bogus'], ['status', '--json'], ['verify', '--nope'], ['new', 'x', '--tiers', 'brief']]) {
    const r = jig(dir, ...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /unknown (flag|option)/, args.join(' '));
  }
  const t = jig(dir, 'new', 'ok2', '--title');
  assert.equal(t.status, 2);
  assert.match(t.stderr, /--title needs a value/);
  for (const v of ['-v', '--version']) assert.match(jig(dir, v).stdout, /^\d+\.\d+\.\d+\n$/, v);
});

test('outside a git repo, commands say so', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jig-nogit-'));
  for (const cmd of ['review', 'observe']) {
    const r = jig(dir, cmd);
    assert.match(r.stdout + r.stderr, /not a git repository/, cmd);
  }
  assert.match(jig(dir, 'doctor').stdout, /not a git repository/);
});

test('the review brief counts files in English', () => {
  const { dir, g } = tempRepo();
  writeFileSync(join(dir, 'a.txt'), 'a\n');
  g('add', '-A'); g('commit', '-qm', 'a');
  writeFileSync(join(dir, 'a.txt'), 'b\n');
  const r = jig(dir, 'review');
  assert.match(r.stdout, /Diff: 1 file, /);
});
