// Acceptance test for the away-mode plan, S2 (check C3): when nobody can
// answer (permission mode auto, dontAsk or bypassPermissions, or
// JIG_AWAY=1), no jig hook returns "ask". Evidence-weakening actions are
// denied with a reason that says to defer and carry on; a CI workflow edit
// gets a note instead. Default and acceptEdits still ask. After 3 denials in
// a row, or 10 in a session, the deny says to stop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, symlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { hook, planRepo, base } from './helpers.mjs';

const PLAN = 'docs/plans/demo/PLAN.md';
const CHECKS = 'docs/plans/demo/checks.json';

// Every place jig asks today, as [name, hook, input builder, env, setup].
const SITES = [
  ['protected test', 'pre-edit', (d) => ({ tool_name: 'Edit', tool_input: { file_path: join(d, 'test/a.accept.test.js'), old_string: '// spec', new_string: '// x' } })],
  ['plan status change', 'pre-edit', (d) => ({ tool_name: 'Edit', tool_input: { file_path: join(d, PLAN), old_string: 'Status: building', new_string: 'Status: shipped' } })],
  ['loosened checks.json', 'pre-edit', (d) => ({ tool_name: 'Write', tool_input: { file_path: join(d, CHECKS), content: '{"version":1,"checks":[]}' } })],
  ['invalid checks.json', 'pre-edit', (d) => ({ tool_name: 'Edit', tool_input: { file_path: join(d, 'src/a.js'), old_string: '1', new_string: '2' } }), {}, (d) => writeFileSync(join(d, CHECKS), '{not json')],
  ['unresolvable symlink', 'pre-edit', (d) => ({ tool_name: 'Write', tool_input: { file_path: join(d, 'src/loop'), content: 'x' } }), {}, (d) => { symlinkSync('loop2', join(d, 'src/loop')); symlinkSync('loop', join(d, 'src/loop2')); }],
  ['gate switch in a rule file', 'pre-edit', (d) => ({ tool_name: 'Write', tool_input: { file_path: join(d, 'CLAUDE.md'), content: 'Use JIG_GATES=observe here.\n' } })],
  ['unappliable rule-file edit', 'pre-edit', (d) => ({ tool_name: 'Edit', tool_input: { file_path: join(d, 'CLAUDE.md'), old_string: 'not there', new_string: 'x' } })],
  ['install', 'pre-bash', () => ({ tool_name: 'Bash', tool_input: { command: 'npm i left-padd' } })],
  ['command too long to judge', 'pre-bash', () => ({ tool_name: 'Bash', tool_input: { command: `npm i ${'a'.repeat(100_001)}` } })],
  ['enforced commit gate', 'pre-bash', () => ({ tool_name: 'Bash', tool_input: { command: 'git commit -m "wip"' } }), { JIG_GATES: 'enforce:commit' }],
];
const WORKFLOW = (d) => ({ tool_name: 'Write', tool_input: { file_path: join(d, '.github/workflows/ci.yml'), content: 'on: push\n' } });

let n = 0;
const sid = () => `s${++n}`; // a fresh session per call, so the breaker doesn't fire
const decision = (o) => o?.hookSpecificOutput?.permissionDecision;
function run(site, mode, env = {}) {
  const [, name, build, siteEnv = {}, setup] = site;
  const { dir } = planRepo();
  setup?.(dir);
  const extra = mode ? { permission_mode: mode } : {};
  return hook(name, base(dir, { ...build(dir), session_id: sid(), ...extra }), { ...siteEnv, ...env });
}

test('default and acceptEdits still ask at every site', () => {
  for (const site of SITES) {
    for (const mode of [undefined, 'default', 'acceptEdits']) {
      assert.equal(decision(run(site, mode)), 'ask', `${site[0]} in ${mode ?? 'no mode'}`);
    }
  }
});

test('away modes deny at every site, never ask or allow, and say to defer', () => {
  const cases = [['auto'], ['dontAsk'], ['bypassPermissions'], ['default', { JIG_AWAY: '1' }]];
  for (const site of SITES) {
    for (const [mode, env] of cases) {
      const out = run(site, mode, env);
      const label = `${site[0]} in ${mode}${env ? ' with JIG_AWAY=1' : ''}`;
      assert.equal(decision(out), 'deny', label);
      const why = out.hookSpecificOutput.permissionDecisionReason;
      assert.match(why, /^jig: /, label);
      assert.match(why, /Deferred:/, label);
      assert.match(why, /another way/, label);
      assert.match(why, /Blocked:/, `${label}: a one-way door blocks instead`);
    }
  }
});

test('the deny keeps the original reason', () => {
  const out = run(SITES[0], 'auto');
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /protected by check C1/);
});

test('a CI workflow edit gets a note in away modes, not a decision', () => {
  const site = ['workflow', 'pre-edit', WORKFLOW];
  assert.equal(decision(run(site)), 'ask');
  for (const mode of ['auto', 'dontAsk', 'bypassPermissions']) {
    const out = run(site, mode);
    assert.equal(decision(out), undefined, mode);
    assert.match(out.hookSpecificOutput.additionalContext, /CI workflow/);
    assert.match(out.hookSpecificOutput.additionalContext, /Deferred:/);
  }
});

test('observed gates stay observed in away modes; gate-less asks still deny', () => {
  assert.equal(run(SITES[0], 'auto', { JIG_GATES: 'observe' }), null, 'protects is observed');
  assert.equal(decision(run(SITES[4], 'auto', { JIG_GATES: 'observe' })), 'deny', 'symlink has no gate');
});

test('quiet calls stay quiet in away modes', () => {
  const { dir } = planRepo();
  assert.equal(hook('pre-bash', base(dir, { permission_mode: 'auto', tool_name: 'Bash', tool_input: { command: 'ls' } })), null);
  assert.equal(hook('pre-edit', base(dir, { permission_mode: 'auto', tool_name: 'Edit', tool_input: { file_path: join(dir, 'src/a.js'), old_string: '1', new_string: '2' } })), null);
});

test('circuit breaker: 3 denials in a row, or 10 in a session, say stop', () => {
  const { dir } = planRepo();
  const bash = (command) => hook('pre-bash', base(dir, { session_id: 'brk', permission_mode: 'auto', tool_name: 'Bash', tool_input: { command } }));
  const deny = () => bash('npm i left-padd').hookSpecificOutput.permissionDecisionReason;
  const stop = /in a row|this session/;
  assert.doesNotMatch(deny(), stop);
  assert.doesNotMatch(deny(), stop);
  const third = deny();
  assert.match(third, /3 jig denials in a row/);
  assert.match(third, /end the session/);
  assert.equal(bash('ls'), null, 'an allowed call resets the run');
  let total = 3;
  let last = '';
  while (total < 10) {
    last = deny(); total++;
    if (total < 10) assert.doesNotMatch(last, stop, `denial ${total}`);
    if (total % 2 === 1 && total < 10) assert.equal(bash('ls'), null);
  }
  assert.match(last, /10 jig denials this session/);
});

test('the breaker counts per session', () => {
  const { dir } = planRepo();
  const deny = (s) => hook('pre-bash', base(dir, { session_id: s, permission_mode: 'auto', tool_name: 'Bash', tool_input: { command: 'npm i left-padd' } })).hookSpecificOutput.permissionDecisionReason;
  deny('a'); deny('a');
  assert.doesNotMatch(deny('b'), /in a row/);
});

test('no repo, no state: away mode in a plain directory leaves no jig files', async () => {
  const { mkdtempSync, readdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const d = mkdtempSync(join(tmpdir(), 'jig-away-'));
  mkdirSync(join(d, 'x'));
  assert.equal(hook('pre-bash', { session_id: 'p', cwd: d, permission_mode: 'auto', tool_name: 'Bash', tool_input: { command: 'ls' } }), null);
  const out = hook('pre-bash', { session_id: 'p', cwd: d, permission_mode: 'auto', tool_name: 'Bash', tool_input: { command: 'npm i left-padd' } });
  assert.equal(decision(out), 'deny', 'a deny outside a repo');
  assert.deepEqual(readdirSync(d), ['x'], 'and still no .jig-state');
});

test('the deny holds when the session state cannot be written', async () => {
  const { rmSync } = await import('node:fs');
  const { dir } = planRepo();
  const sessions = join(dir, '.git/jig/sessions');
  rmSync(sessions, { recursive: true, force: true });
  mkdirSync(sessions, { recursive: true });
  mkdirSync(join(sessions, 'stuck.json')); // a directory where the state file goes: reads and writes fail
  const input = (command) => base(dir, { session_id: 'stuck', permission_mode: 'auto', tool_name: 'Bash', tool_input: { command } });
  assert.equal(decision(hook('pre-bash', input('npm i left-padd'))), 'deny');
  assert.equal(hook('pre-bash', input('ls')), null, 'a quiet call stays quiet');
  const edit = hook('pre-edit', base(dir, { session_id: 'stuck', permission_mode: 'auto', tool_name: 'Edit', tool_input: { file_path: join(dir, 'test/a.accept.test.js'), old_string: '// spec', new_string: '// x' } }));
  assert.equal(decision(edit), 'deny', 'protected test');
});
