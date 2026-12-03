// Asks that interrupted auto-mode sessions for nothing. In auto mode a hook
// "ask" always becomes a prompt, so a false ask costs the owner a click.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync, realpathSync, mkdtempSync, cpSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { hook, planRepo, base } from './helpers.mjs';
import { installedPackages } from '../cli/lib/hooks.mjs';

const names = (cmd) => installedPackages(cmd).map((p) => p.name);

test('redirections, flag values and quoted text are not package names', () => {
  assert.deepEqual(names('npm install 2>&1 | tail -3'), []);
  assert.deepEqual(names('npm install >/dev/null'), []);
  assert.deepEqual(names('npm install > out.log'), []);
  assert.deepEqual(names('npm i -w apps/web astro'), ['astro']);
  assert.deepEqual(names('npm i --workspace=apps/web astro'), ['astro']);
  assert.deepEqual(names('pnpm add --filter web zod'), ['zod']);
  // 2.6.0: a name in a variable can't be checked, so it asks as written.
  assert.deepEqual(names('npm i $PKG'), ['$PKG']);
});

test('real installs still name their packages', () => {
  assert.deepEqual(names('npm i left-pad'), ['left-pad']);
  assert.deepEqual(names('npm i "left-pad" 2>&1'), ['left-pad']);
  assert.deepEqual(names('cd web && npm install -D vitest@3 && npm test'), ['vitest@3']);
  assert.deepEqual(names('pip install requests>=2'), ['requests>=2']);
});

test('checks.json invalid in a field other than protects: only protected files ask', () => {
  const { dir } = planRepo();
  writeFileSync(join(dir, 'docs/plans/demo/checks.json'), JSON.stringify({ version: 1, checks: [{ id: 'C1', slice: 'S1', kind: 'bogus', cmd: 'node -e ""', timeout_s: 10, protects: ['test/a.accept.test.js'] }] }));
  assert.equal(hook('pre-edit', base(dir, { tool_input: { file_path: join(dir, 'src/a.js') } })), null, 'an unprotected file');
  const out = hook('pre-edit', base(dir, { tool_input: { file_path: join(dir, 'test/a.accept.test.js') } }));
  assert.equal(out.hookSpecificOutput.permissionDecision, 'ask', 'a protected file');
});

test('with checks.json invalid elsewhere, the plan-status freeze still asks, and a checks.json edit asks', () => {
  const { dir, planPath } = planRepo();
  const cj = join(dir, 'docs/plans/demo/checks.json');
  writeFileSync(cj, JSON.stringify({ version: 1, checks: [{ id: 'C1', slice: 'S1', kind: 'bogus', cmd: 'node -e ""', timeout_s: 10, protects: ['test/a.accept.test.js'] }] }));
  const out = hook('pre-edit', base(dir, { tool_name: 'Edit', tool_input: { file_path: planPath, old_string: 'Status: building', new_string: 'Status: draft' } }));
  assert.equal(out?.hookSpecificOutput?.permissionDecision, 'ask', 'status change');
  const fix = hook('pre-edit', base(dir, { tool_name: 'Write', tool_input: { file_path: cj, content: JSON.stringify({ version: 1, checks: [{ id: 'C1', slice: 'S1', kind: 'acceptance', cmd: 'node -e ""', timeout_s: 10, fast: true, protects: ['test/a.accept.test.js'] }] }) } }));
  // While checks.json is invalid, an edit to it can't be compared with a
  // trustworthy baseline, so it asks (fail closed), as it did before 2.4.1.
  assert.equal(fix?.hookSpecificOutput?.permissionDecision, 'ask', 'checks.json edit');
  assert.match(fix.hookSpecificOutput.permissionDecisionReason, /invalid/);
});

test('installs hidden in a shell -c string, behind a flag the tool lacks, or on a continuation line still ask', () => {
  assert.deepEqual(names('bash -c "npm i evil-pkg"'), ['evil-pkg']);
  assert.deepEqual(names("sh -c 'pip install evil-pkg'"), ['evil-pkg']);
  assert.deepEqual(names('npm i -F evil-pkg'), ['evil-pkg'], 'npm has no -F');
  assert.deepEqual(names('npm i -C evil-pkg'), ['evil-pkg'], 'npm has no -C');
  assert.deepEqual(names('pip install -w evil-pkg'), ['evil-pkg'], 'pip -w is not a workspace');
  assert.deepEqual(names('npm i \\\n  evil-pkg'), ['evil-pkg']);
});

// Transcripts, 2026-12-03: 93 of 242 runner asks were `cd <sibling worktree>
// && npx vitest`, and most of the rest were `cd <repo>; npx …`.
test('a worktree the repo lists is trusted like the repo; one it does not list is not', () => {
  const { dir, g } = planRepo();
  g('commit', '-q', '--allow-empty', '-m', 'x');
  const wt = `${dir}-wt`;
  g('worktree', 'add', '-q', wt);
  for (const d of [join(wt, 'web'), join(dir, 'web')]) {
    mkdirSync(join(d, 'node_modules/.bin'), { recursive: true });
    writeFileSync(join(d, 'package.json'), '{}');
    writeFileSync(join(d, 'node_modules/.bin/vitest'), '');
  }
  // A copy of the worktree, .git file and all, that the repo never registered.
  const fake = join(realpathSync(mkdtempSync(join(tmpdir(), 'jig-fake-'))), 'wt');
  cpSync(wt, fake, { recursive: true });
  const asks = (cmd) => installedPackages(cmd, { cwd: dir, root: dir }).length > 0;
  for (const cmd of [`cd ${wt}/web && npx vitest run`, `cd ${wt}/web && TZ=UTC npx vitest run`, `cd ${dir}/web; npx vitest run`, `cd ${wt}/web; timeout 300 npx vitest`])
    assert.equal(asks(cmd), false, cmd);
  for (const cmd of [`cd ${fake}/web && npx vitest`, `cd ${wt}/web; npx tsc`, `cd ${wt}/web && npx vitest-evil`, `cd ${wt}/web && npm_config_prefix=/tmp npx vitest`, `cd ${wt}/web && HOME=/tmp npx vitest`, `cd ${wt}/web && TZ=UTC npm_config_registry=x npx vitest`, `cd ${wt}; npx vitest`])
    assert.equal(asks(cmd), true, cmd);
});

test('cd into a directory that can\'t be entered keeps the ask', () => {
  const { dir } = planRepo();
  mkdirSync(join(dir, 'web/node_modules/.bin'), { recursive: true });
  writeFileSync(join(dir, 'web/package.json'), '{}');
  writeFileSync(join(dir, 'web/node_modules/.bin/vitest'), '');
  chmodSync(join(dir, 'web'), 0o600);
  try {
    // cd fails, so npx runs from the start directory, where vitest isn't local.
    assert.equal(installedPackages('cd web; npx vitest', { cwd: dir, root: dir }).length > 0, true);
  } finally { chmodSync(join(dir, 'web'), 0o755); }
});

// The rest of those asks chained other commands before the npx. Read-only
// ones are safe; anything that writes can delete the local bin, or add a
// package.json that moves npm's prefix, after jig has looked.
test('read-only commands may come before a local bin; writers may not', () => {
  const { dir } = planRepo();
  mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{}');
  writeFileSync(join(dir, 'node_modules/.bin/tsc'), '');
  mkdirSync(join(dir, 'web'));
  const asks = (cmd) => installedPackages(cmd, { cwd: dir, root: dir }).length > 0;
  for (const cmd of [
    'cat a.txt | tr a b | cut -c1-3 && npx tsc', 'npx tsc >&2', 'npx tsc 2>&-', 'jq . a.json && TZ=UTC npx tsc', 'npx tsc 2>&1 | tail -3', 'npx tsc > /dev/null',
    'grep -c "a > b" x && npx tsc',
  ]) assert.equal(asks(cmd), false, cmd);
  for (const cmd of [
    'rm -rf node_modules && npx tsc', 'echo {} >&package.json && npx tsc', 'echo {} >& package.json; npx tsc', 'echo {} >|package.json && npx tsc', 'echo {} &>package.json && npx tsc',
    'uniq ../package.json package.json && npx tsc', 'sort -o package.json x && npx tsc', 'rg --pre rm x node_modules/.bin/tsc; npx tsc', 'mkdir web/node_modules; cd web && npx tsc', 'echo {} > web/package.json; cd web && npx tsc',
    'cat x >> package.json && npx tsc', "python3 - <<'EOF'\nimport shutil\nEOF\nnpx tsc", "sed -n 's/a/b/w package.json' x && npx tsc",
    'git clean -fdx && npx tsc', 'source env.sh && npx tsc', 'export npm_config_prefix=/tmp && npx tsc', 'pushd /tmp && npx tsc',
    '{ cd /tmp; } && npx tsc', 'eval "x" && npx tsc', 'xargs npx tsc < list', 'env -C /tmp npx tsc',
    "bash -c 'npx tsc'", 'jq . a.json && npx left-pad-xyz', 'find . -exec npx tsc \\;',
  ]) assert.equal(asks(cmd), true, cmd);
});

// S3 review round 1: commands that got past the local-bin skip.
test('timeout wraps only a runner; cd can\'t take an option', () => {
  const { dir } = planRepo();
  mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{}');
  writeFileSync(join(dir, 'node_modules/.bin/tsc'), '');
  for (const d of ['-', '-P', '+1']) { mkdirSync(join(dir, d, 'node_modules/.bin'), { recursive: true }); writeFileSync(join(dir, d, 'package.json'), '{}'); writeFileSync(join(dir, d, 'node_modules/.bin/tsc'), ''); }
  const asks = (cmd) => installedPackages(cmd, { cwd: dir, root: dir }).length > 0;
  for (const cmd of ['timeout 300 npx tsc', 'TZ=UTC timeout 60 npx tsc --noEmit']) assert.equal(asks(cmd), false, cmd);
  for (const cmd of [
    'timeout 9 rm -rf node_modules && npx tsc', 'timeout 9 sh -c "rm -rf node_modules" ; npx tsc', 'timeout -k 5 9 npx tsc',
    'cd - && npx tsc', 'cd -P && npx tsc', 'cd +1 && npx tsc', 'cd -L; npx tsc',
  ]) assert.equal(asks(cmd), true, cmd);
});

// S3 review round 3: package-manager commands that run code or write files.
test('only a runner or an install may share a command with a local bin', () => {
  const { dir } = planRepo();
  mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{}');
  writeFileSync(join(dir, 'node_modules/.bin/tsc'), '');
  mkdirSync(join(dir, 'web'));
  const found = (cmd) => installedPackages(cmd, { cwd: dir, root: dir }).map((p) => p.name);
  assert.deepEqual(found('npm i -D left-pad && npx tsc -p .'), ['left-pad']);
  for (const cmd of ['pnpm exec tsc && npx tsc', 'npm ci && npx tsc', 'npx tsc && npx tsc --build']) assert.deepEqual(found(cmd), [], cmd);
  for (const cmd of ['cd web && npm init -y && npx tsc', 'npm rm typescript && npx tsc', 'npm prune && npx tsc', 'npm run clean && npx tsc', 'node -e "1" && npx tsc', 'yarn remove typescript; npx tsc'])
    assert.ok(found(cmd).includes('tsc'), cmd);
});
