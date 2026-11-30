// 2.7.0: a runner fetch (npx, dlx, uvx, create...) still asks, but says what
// it is: code fetched and run without being added to the repo, pinned or
// not. The dependency wording ("one-way door ... record it in Decisions")
// stays for installs. No skip is keyed on a package name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { hook, base } from './helpers.mjs';
import { tempRepo } from './verify.test.mjs';
import { execFileSync } from 'node:child_process';
import { URL } from 'node:url';

const gitDir = (dir) => execFileSync('git', ['rev-parse', '--absolute-git-dir'], { cwd: dir, encoding: 'utf8' }).trim();

const reason = (out) => out?.hookSpecificOutput?.permissionDecisionReason ?? '';
const asked = (out) => out?.hookSpecificOutput?.permissionDecision === 'ask';
function run(cmd, env) {
  const { dir } = tempRepo();
  return { dir, out: hook('pre-bash', base(dir, { tool_input: { command: cmd } }), env) };
}

test('an unpinned runner asks with fetch-and-run wording, not dependency wording', () => {
  for (const [cmd, name] of [
    ['npx -y modern-web-guidance@latest search dialog', 'modern-web-guidance@latest'],
    ['npx leftpad-xyz', 'leftpad-xyz'],
    ['bunx foo', 'foo'],
    ['pnpx foo', 'foo'],
    ['uvx ruff check', 'ruff'],
    ['npm exec foo', 'foo'],
    ['npm x foo', 'foo'],
    ['pnpm dlx foo', 'foo'],
    ['yarn dlx foo', 'foo'],
    ['bun x foo', 'foo'],
    ['pipx run black', 'black'],
    ['uv tool run ruff', 'ruff'],
  ]) {
    const { out } = run(cmd);
    assert.ok(asked(out), `${cmd} asks`);
    const r = reason(out);
    assert.match(r, /fetches and runs/, cmd);
    assert.ok(r.includes(name), `${cmd} names ${name}: ${r}`);
    assert.match(r, /without adding it to the repo/, cmd);
    assert.match(r, /no exact version jig can confirm/, cmd);
    assert.doesNotMatch(r, /one-way door|Decisions|this adds/, cmd);
  }
});

test('an exact version is reported as pinned', () => {
  for (const cmd of ['npx foo@1.2.3', 'pnpm dlx @scope/x@2.0.0', 'uvx ruff@0.6.1 check', 'uvx ruff==0.6.1 check']) {
    const r = reason(run(cmd).out);
    assert.match(r, /fetches and runs/, cmd);
    assert.doesNotMatch(r, /no exact version/, cmd);
    assert.match(r, /names an exact version/, cmd);
  }
  // A range or a tag is not a pin.
  for (const cmd of ['npx foo@^1.2.3', 'npx foo@next', 'npx foo@1']) assert.match(reason(run(cmd).out), /no exact version jig can confirm/, cmd);
  // A flag that can change the source, or a non-registry spec, is never called pinned.
  for (const cmd of ['npx -p evil@latest foo@1.2.3', 'npx --registry=https://evil.example foo@1.2.3', 'uvx --from git+https://x/y ruff@0.6.1', 'npx github:a/b@1.2.3', 'npx https://x/y@1.2.3', 'pnpm dlx --package=evil x@1.0.0'])
    assert.match(reason(run(cmd).out), /no exact version jig can confirm/, cmd);
});

test('create of a non-registry spec is shown as written', () => {
  for (const cmd of ['npm init github:evil/thing', 'npm create https://x.example/t.tgz', 'yarn create git+https://x/y.git']) {
    const r = reason(run(cmd).out);
    assert.match(r, /not a registry name/, cmd);
    assert.doesNotMatch(r, /create-(github|\.|git)/, cmd);
  }
});

test('create and init name the create- package they run', () => {
  for (const [cmd, shown] of [['npm init vite@latest app', 'create-vite@latest'], ['npm create vite', 'create-vite'], ['yarn create next-app', 'create-next-app'], ['pnpm create @scope/thing', '@scope/create-thing']]) {
    const r = reason(run(cmd).out);
    assert.match(r, /fetches and runs/, cmd);
    assert.ok(r.includes(shown), `${cmd} shows ${shown}: ${r}`);
  }
});

test('an install keeps the dependency wording', () => {
  for (const cmd of ['npm i foo', 'pip install requests', 'cargo add serde']) {
    const r = reason(run(cmd).out);
    assert.match(r, /this adds .*A new dependency is a one-way door/, cmd);
    assert.doesNotMatch(r, /fetches and runs/, cmd);
  }
});

test('an install and a runner in one command get both sentences', () => {
  const r = reason(run('npx -y a@latest x && npm i b').out);
  assert.match(r, /this adds b \(npm\)/);
  assert.match(r, /fetches and runs a@latest/);
});

test('a runner and an install of the same name keep both sentences', () => {
  for (const [cmd, name] of [['npx tailwindcss init && npm i -D tailwindcss', 'tailwindcss'], ['npm i foo && npx foo', 'foo']]) {
    const r = reason(run(cmd).out);
    assert.match(r, new RegExp(`this adds ${name} \\(npm\\)`), cmd);
    assert.match(r, new RegExp(`fetches and runs ${name}`), cmd);
  }
});

test('observe mode still logs a runner ask and prints nothing', () => {
  const { dir, out } = run('npx -y modern-web-guidance@latest search dialog', { JIG_GATES: 'observe' });
  assert.equal(out, null);
  const log = join(gitDir(dir), 'jig', 'observe.jsonl');
  assert.ok(existsSync(log));
  const last = JSON.parse(readFileSync(log, 'utf8').trim().split('\n').pop());
  assert.equal(last.gate, 'install');
  assert.match(JSON.stringify(last), /fetches and runs modern-web-guidance@latest/);
});

test('no skip is keyed on a package name', () => {
  assert.doesNotMatch(readFileSync(new URL('../cli/lib/hooks.mjs', import.meta.url), 'utf8'), /modern-web-guidance/);
});
