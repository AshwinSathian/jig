// 2.6.0: a brief plan's backticked Checks commands are its checks. `jig
// verify` runs them, and the Stop hook holds a brief plan to them the same
// way it holds a full plan to checks.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { hook, base, CLI } from './helpers.mjs';
import { tempRepo } from './verify.test.mjs';

const jig = (dir, ...args) => spawnSync('node', [CLI, ...args], { cwd: dir, encoding: 'utf8' });

function briefRepo(checks = '`node t.js`, `node -e "process.exit(0)"` passes') {
  const { dir, g } = tempRepo();
  writeFileSync(join(dir, 't.js'), 'process.exit(0);\n');
  mkdirSync(join(dir, 'docs/plans/fix'), { recursive: true });
  const plan = join(dir, 'docs/plans/fix/PLAN.md');
  writeFileSync(plan, `# Fix

Status: building · Tier: brief · Baseline: none · Updated: 2026-11-30
Now: S1 in progress.

## Outcome
The fix holds.
Done when:
- \`node t.js\` exits 0

## Decisions
- None needed. Reason: one file.

## Out of scope
- Nothing.

## Questions
- None.

## Assumptions
- None.

## Slices

### S1: Fix it [doing]
Touch: \`t.js\`
Checks: ${checks}

## Log
- 2026-11-30: Plan started.
`);
  g('add', '-A'); g('commit', '-qm', 'plan');
  return { dir, g, plan };
}

test('jig verify runs a brief slice\'s commands and records them', () => {
  const { dir, plan } = briefRepo();
  const r = jig(dir, 'verify', '--record');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /PASS S1\.1 .*node t\.js/);
  assert.match(r.stdout, /PASS S1\.2 /);
  assert.match(r.stdout, /2\/2 passed/);
  assert.match(readFileSync(plan, 'utf8'), /jig verify S1: S1\.1 pass; S1\.2 pass/);
});

test('a failing brief command fails verify', () => {
  const { dir } = briefRepo();
  writeFileSync(join(dir, 't.js'), 'process.exit(3);\n');
  const r = jig(dir, 'verify');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL S1\.1/);
});

test('the Stop hook holds a brief plan to its commands', () => {
  const { dir } = briefRepo();
  hook('session-start', base(dir));
  writeFileSync(join(dir, 't.js'), 'process.exit(0); // edited\n');
  const out = hook('stop', base(dir));
  assert.equal(out?.decision, 'block', 'an unverified change blocks');
  assert.match(out.reason, /t\.js/, 'the block names the changed file');
  assert.equal(jig(dir, 'verify', '--record').status, 0);
  assert.equal(hook('stop', base(dir)), null, 'a passing verify lets it through');
});

test('a brief plan with no backticked command has nothing to verify, and says so', () => {
  const { dir } = briefRepo('C1');
  const r = jig(dir, 'verify');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /no checks\.json .* and S1 lists no commands/);
});

test('a brief plan\'s Checks commands are frozen like checks.json', () => {
  const { dir, plan } = briefRepo();
  const text = readFileSync(plan, 'utf8');
  const loosen = hook('pre-edit', base(dir, { tool_name: 'Edit', tool_input: { file_path: plan, old_string: 'Checks: `node t.js`', new_string: 'Checks: `true`' } }));
  assert.equal(loosen?.hookSpecificOutput?.permissionDecision, 'ask', 'changing a command asks');
  assert.match(loosen.hookSpecificOutput.permissionDecisionReason, /S1\.1/);
  const add = hook('pre-edit', base(dir, { tool_name: 'Edit', tool_input: { file_path: plan, old_string: 'passes', new_string: 'passes, `node -e 1`' } }));
  assert.notEqual(add?.hookSpecificOutput?.permissionDecision, 'ask', 'adding a command does not ask');
  // A Bash edit skips the hook; verify names the loosened check in the Log.
  writeFileSync(plan, text.replace('Checks: `node t.js`', 'Checks: `true`'));
  const r = jig(dir, 'verify', '--record');
  assert.match(r.stdout, /checks changed since HEAD: S1\.1 \(cmd\)/);
  assert.match(readFileSync(plan, 'utf8'), /checks changed since HEAD: S1\.1/);
});

test('review round 2: a new checks.json cannot replace frozen brief commands', () => {
  const { dir, plan } = briefRepo();
  const cj = join(dir, 'docs/plans/fix/checks.json');
  const body = JSON.stringify({ version: 1, checks: [{ id: 'C1', slice: 'S1', kind: 'acceptance', cmd: 'true' }] });
  const out = hook('pre-edit', base(dir, { tool_name: 'Write', tool_input: { file_path: cj, content: body } }));
  assert.equal(out?.hookSpecificOutput?.permissionDecision, 'ask');
  const upper = hook('pre-edit', base(dir, { tool_name: 'Write', tool_input: { file_path: join(dir, 'docs/plans/fix/Checks.JSON'), content: body } }));
  assert.equal(upper?.hookSpecificOutput?.permissionDecision, 'ask', 'a case variant asks too');
  writeFileSync(cj, body); // through Bash: verify names what was lost
  const r = jig(dir, 'verify', '--record');
  assert.match(r.stdout, /checks changed since HEAD: S1\.1 \(removed\)/);
  assert.match(readFileSync(plan, 'utf8'), /S1\.1 \(removed\)/);
});

test('review round 2: a brief slice with no commands is not held by Stop', () => {
  const { dir, plan, g } = briefRepo();
  writeFileSync(plan, readFileSync(plan, 'utf8').replace('### S1: Fix it [doing]', '### S1: Fix it [done]').replace('\n## Log', '### S2: Wording [doing]\nTouch: `t.js`\nChecks: read the page and confirm the wording\n\n## Log'));
  g('add', '-A'); g('commit', '-qm', 's2');
  hook('session-start', base(dir));
  writeFileSync(join(dir, 't.js'), 'process.exit(0); // s2\n');
  assert.equal(hook('stop', base(dir)), null);
});

test('review round 2: Stop lists staged files too', () => {
  const { dir, g } = briefRepo();
  hook('session-start', base(dir));
  writeFileSync(join(dir, 'staged.js'), '1\n'); g('add', 'staged.js');
  assert.match(hook('stop', base(dir))?.reason ?? '', /staged\.js/);
});
