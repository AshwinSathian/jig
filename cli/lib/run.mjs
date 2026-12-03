// jig run: build an approved plan one fresh headless `claude -p` session per
// slice, on a local jig/<slug> branch, until the plan ships or a stop
// condition or cap ends it. The driver, not the agent, decides whether a
// slice passed: it runs the checks itself after every session, in a
// throwaway worktree of the new HEAD. Each session runs in Claude Code's
// sandbox, unable to write the checks, jig's state or a protected test that
// already exists, and with only package registries on the network. Every run
// writes a report to .git/jig/runs/ and notifies the owner.
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, readdirSync, statSync, lstatSync, readlinkSync } from 'node:fs';
import { join, relative, basename, dirname, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { URL } from 'node:url';
import { createHash } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { git, headSha, stateDir, treeId } from './git.mjs';
import { readPlan, plansDir } from './status.mjs';
import { logEntries, parsePlan } from './plan.mjs';
import { planChecks, briefChecks, snapshot, loosened } from './checks.mjs';
import { runCheck, logLine, appendLog, workTree } from './verify.mjs';
import { pathMatches } from './hooks.mjs';
import { tamperSignals, diffFiles, recordReview } from './review.mjs';

export const RUN_DEFAULTS = { budget: 10, maxSlices: 5, timeoutMin: 60 };
const ROW = 3;
const TOTAL = 10;

const short = (sha) => (sha ?? '').slice(0, 7);
const checkSet = (planPath) => planChecks(planPath, readPlan(planPath)).data?.checks ?? [];

// The plan's checks as commit `ref` has them: checks.json, else the brief
// Checks in PLAN.md. Null when the ref has neither.
function checksAt(root, ref, rel, checksPath) {
  const show = (p) => git(root, ['show', `${ref}:${p}`]);
  const json = show(relative(root, checksPath));
  if (json !== null) { try { return JSON.parse(json).checks ?? []; } catch { return null; } }
  const text = show(rel);
  return text === null ? null : briefChecks(parsePlan(text));
}

// The network a session reaches: package registries, and no git host, so
// nothing leaves the machine through git, whatever runs it.
const REGISTRIES = ['registry.npmjs.org', 'registry.yarnpkg.com', 'pypi.org', 'files.pythonhosted.org', 'crates.io', 'index.crates.io', 'static.crates.io', 'proxy.golang.org', 'sum.golang.org', 'rubygems.org', 'repo.packagist.org', 'api.nuget.org', 'jsr.io'];
// Package-manager caches an install writes (S1: npm failed with EPERM until
// ~/.npm was writable). Linux ignores the ones that don't exist.
// ponytail: a fixed list per ecosystem; read each manager's configured cache
// dir if an install fails on one that moved it.
const CACHES = ['~/.npm', '~/.cache/pip', '~/Library/Caches/pip', '~/.cache/yarn', '~/Library/Caches/Yarn', '~/.yarn/berry', '~/Library/pnpm', '~/.local/share/pnpm', '~/.bun/install/cache', '~/.cargo/registry', '~/.cargo/git', '~/go/pkg/mod', '~/.cache/go-build', '~/Library/Caches/go-build'];
// Dependency dirs linked into the verify worktree, which git doesn't fill.
// ponytail: top level only; a monorepo's nested node_modules get installed
// state from the root one or fail the check, and need a list if they do.
const DEPS = ['node_modules', '.venv', 'venv', 'vendor'];
// A session can write those dirs (installs need to), so one could patch a
// test runner there. Each is fingerprinted when the run starts; one that
// differs later isn't linked: node_modules is installed afresh from the
// committed lockfile, the rest stop the run. --ignore-scripts because this
// install runs outside the sandbox, from a lockfile the agent could edit.
// ponytail: a package that needs its install script fails its checks
// instead; run its script in the session and commit what it builds.
const INSTALL = [
  ['package-lock.json', 'npm ci --ignore-scripts --no-audit --no-fund'],
  ['npm-shrinkwrap.json', 'npm ci --ignore-scripts --no-audit --no-fund'],
  ['pnpm-lock.yaml', 'pnpm install --frozen-lockfile --ignore-scripts'],
  ['yarn.lock', 'yarn install --frozen-lockfile --ignore-scripts'],
  ['bun.lock', 'bun install --frozen-lockfile --ignore-scripts'],
  ['bun.lockb', 'bun install --frozen-lockfile --ignore-scripts'],
];
// Every file under each dependency dir, by path and bytes (a link by target).
// ponytail: reads every byte (seconds on a large node_modules) at the start
// and once per verify; keep a size+mtime index if that shows in run time.
function depsState(root) {
  const out = new Map();
  for (const d of DEPS) {
    const base = join(root, d);
    if (!existsSync(base)) continue;
    const h = createHash('sha256');
    for (const f of readdirSync(base, { recursive: true }).sort()) {
      const p = join(base, f);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) h.update(`${f}\0l\0${readlinkSync(p)}\0`);
      else if (st.isFile()) h.update(`${f}\0f\0`).update(readFileSync(p)).update('\0');
    }
    out.set(d, h.digest('hex'));
  }
  return out;
}

// Why the sandbox can't run here, or null. Only macOS and Linux have it, and
// Linux needs bubblewrap and socat.
const onPath = (bin) => (process.env.PATH ?? '').split(delimiter).some((d) => d && existsSync(join(d, bin)));
// JIG_SANDBOX_PLATFORM stands in for the platform in tests (the driver's
// environment, which a session can't set).
export function sandboxProblem(platform = process.env.JIG_SANDBOX_PLATFORM || process.platform, has = onPath) {
  if (platform === 'darwin') return null;
  if (platform !== 'linux') return `jig run needs Claude Code's sandbox, which runs only on macOS and Linux, not ${platform}`;
  const miss = ['bwrap', 'socat'].filter((b) => !has(b));
  return miss.length ? `jig run needs Claude Code's sandbox, which on Linux needs ${miss.join(' and ')} on PATH (sudo apt-get install bubblewrap socat)` : null;
}

// Every file a `protects` pattern matches now, with hashes of its bytes on
// disk and in HEAD (null when HEAD doesn't have it). The checks run on HEAD,
// so a commit built through the index (`git update-index --cacheinfo`),
// which never writes the file, has to show up too.
export function protectedFiles(root, checks) {
  const pats = checks.flatMap((c) => c.protects ?? []);
  if (!pats.length) return new Map();
  const files = (git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']) ?? '').split('\0').filter(Boolean);
  return new Map([...new Set(files)].filter((f) => pats.some((p) => pathMatches(f, p))).sort().map((f) => [f, { disk: fileHash(join(root, f)), head: headHash(root, f) }]));
}
const sha = (b) => createHash('sha256').update(b).digest('hex');
const fileHash = (p) => { try { return sha(readFileSync(p)); } catch { return null; } };
// ponytail: raw blob bytes; a file under an eol or clean filter reads as
// changed once committed, a false stop rather than a miss.
const headHash = (root, f) => { const r = spawnSync('git', ['cat-file', 'blob', `HEAD:${f}`], { cwd: root }); return r.status === 0 ? sha(r.stdout) : null; };
// A frozen file is unchanged when its bytes on disk are, and HEAD still has
// the copy it had, or, for a test written but not committed when frozen,
// now has exactly those bytes.
const frozenOk = (root, f, e) => { const h = headHash(root, f); return fileHash(join(root, f)) === e.disk && (h === e.head || (e.head === null && h === e.disk)); };

// Every remote's refs, or null for one that can't be reached.
function remoteRefs(root) {
  const out = new Map();
  for (const r of (git(root, ['remote']) ?? '').split('\n').filter(Boolean)) {
    const ls = spawnSync('git', ['ls-remote', r], { cwd: root, encoding: 'utf8', timeout: 30_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    out.set(r, ls.status === 0 ? ls.stdout : null);
  }
  return out;
}

// The settings every session runs with. Bash runs in the sandbox, which
// can't write checks.json, .git/jig (evidence, run state, these settings) or
// a protected file that existed when the session started; `Edit()` denies
// cover the file tools, and Claude Code adds them to the sandbox's list too.
// A protected test the slice has yet to write stays writable until the next
// session. No push, merge or branch switch by name; the network allowlist
// stops a script that tries.
export function sessionSettings(root, checksPath, frozen) {
  // Also what runs outside the sandbox later: git's config and hooks (the
  // driver's own git calls would run what they name) and the project's
  // .claude settings (a hook there runs unsandboxed in the next session).
  const files = [...(existsSync(checksPath) ? [checksPath] : []), ...[...frozen.keys()].map((f) => join(root, f)), ...trustedPaths(root)];
  const state = stateDir(root);
  return {
    sandbox: {
      enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false,
      network: { allowedDomains: REGISTRIES },
      filesystem: { allowWrite: CACHES, denyWrite: [state, ...files] },
    },
    permissions: {
      deny: [`Edit(/${state}/**)`, ...files.map((f) => `Edit(/${f})`), 'Bash(git push)', 'Bash(git push *)', 'Bash(gh pr merge *)', 'Bash(git switch *)', 'Bash(git checkout *)'],
      disableBypassPermissionsMode: 'disable',
    },
  };
}

// Paths a session must not write because something outside the sandbox
// executes them: git's config and hooks, and the project's Claude settings.
function trustedPaths(root) {
  const common = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])?.trim() || join(root, '.git');
  // info/exclude: a name added there hides a file from status and ls-files.
  return [join(common, 'config'), join(common, 'hooks'), join(common, 'info', 'exclude'), join(root, '.claude'), ...PM_CONFIG.map((f) => join(root, f))];
}
// Package-manager config the driver's reinstall would obey: each can run
// code (yarnPath, a pnpmfile, npm's git or script-shell) or redirect where
// packages come from.
const PM_CONFIG = ['.npmrc', '.yarnrc', '.yarnrc.yml', '.yarn/releases', '.yarn/plugins', '.pnpmfile.cjs', '.pnpmfile.mjs', 'pnpm-workspace.yaml', 'bunfig.toml'];
// A lockfile key the install may write: nested node_modules paths only, each
// segment a plain package name, so nothing lands outside node_modules.
const LOCK_KEY = /^(?:node_modules\/(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*\/)*node_modules\/(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i;
const DEP_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];

// Why package.json at HEAD can't be installed from, or null: dependencies
// may only be added; every other field (packageManager, overrides,
// workspaces, scripts...) must be as the run started.
export function packageJsonProblem(startText, headText) {
  let a; let b;
  try { a = startText ? JSON.parse(startText) : {}; b = headText ? JSON.parse(headText) : {}; } catch (e) { return `package.json doesn't parse (${e.message})`; }
  const rest = (o) => JSON.stringify(Object.fromEntries(Object.entries(o).filter(([k]) => !DEP_FIELDS.includes(k)).sort()));
  if (rest(a) !== rest(b)) return 'package.json changed outside its dependency lists since the run started';
  for (const f of DEP_FIELDS) {
    for (const [name, spec] of Object.entries(a[f] ?? {})) if (b[f]?.[name] !== spec) return `${f}.${name} changed in package.json since the run started`;
    // An added one names a registry version or range: no file:, link:,
    // workspace:, npm: alias, git, URL or path.
    for (const [name, spec] of Object.entries(b[f] ?? {})) if (!(name in (a[f] ?? {})) && (typeof spec !== 'string' || /[:/#\\]|^\./.test(spec))) return `${f}.${name} was added as ${JSON.stringify(spec)}; jig run installs only a registry version or range`;
  }
  return null;
}

// Why an npm lockfile at HEAD can't be installed by the driver, or null:
// every package the run started with must be unchanged, and a new one must
// come from the npm registry with an integrity hash (no link, file, git or
// other tarball), so a lockfile can't swap in a doctored test runner.
export function npmLockProblem(startText, headText) {
  let a; let b;
  try { a = startText ? JSON.parse(startText) : { packages: {} }; b = JSON.parse(headText); } catch (e) { return `the lockfile doesn't parse (${e.message})`; }
  if (!b.packages) return 'the lockfile has no "packages" (lockfileVersion 1); jig run reinstalls only v2 and v3';
  const same = (x, y) => ['version', 'resolved', 'integrity', 'link', 'inBundle', 'name'].every((k) => x?.[k] === y?.[k]);
  for (const [k, v] of Object.entries(b.packages)) {
    if (k === '') continue;
    if (!LOCK_KEY.test(k) || k.split('/').some((x) => x === '.' || x === '..')) return `${k} isn't a node_modules path the lockfile may install to`;
    const old = a.packages?.[k];
    if (old) { if (!same(old, v)) return `${k} changed in the lockfile since the run started`; continue; }
    if (v.link) return `${k} is a new linked package`;
    if (v.inBundle) return `${k} is a new bundled package, which the lockfile can't vouch for`;
    // The tarball must be this entry's own package and version, named by the
    // key's last node_modules/ segment. A new alias isn't allowed: its name
    // field would let any key install any package.
    if (v.name !== undefined) return `${k} is a new alias (name ${v.name})`;
    const name = k.slice(k.lastIndexOf('node_modules/') + 'node_modules/'.length);
    const want = `/${name}/-/${name.split('/').pop()}-${v.version}.tgz`;
    const url = (() => { try { return new URL(v.resolved); } catch { return null; } })();
    if (!url || url.protocol !== 'https:' || !['registry.npmjs.org', 'registry.yarnpkg.com'].includes(url.host) || url.pathname !== want || url.search || !v.integrity) return `${k} is new and isn't ${name}@${v.version} from the npm registry with an integrity hash (${v.resolved ?? 'no resolved'})`;
  }
  return null;
}

// A fingerprint of those paths and of jig's own records, so a change made
// where the sandbox doesn't reach (agent code that a check runs) is seen
// before the driver runs git again or trusts the evidence file.
function trustedState(root) {
  const state = stateDir(root);
  const files = [...trustedPaths(root), join(state, 'evidence.jsonl'), join(state, 'reviews.jsonl')].flatMap((p) => {
    try { return statSync(p).isDirectory() ? readdirSync(p, { recursive: true }).map((f) => join(p, f)).filter((f) => statSync(f).isFile()).sort() : [p]; } catch { return []; }
  });
  return new Map(files.map((f) => [relative(root, f), fileHash(f)]));
}
const stateDiff = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k));

// The given checks, run on a throwaway worktree of HEAD: the committed work,
// not whatever the session left uncommitted, and away from the files the
// driver compares afterwards.
function worktreeVerify(root, checks, depsAtStart, { locks, pmConfigAtStart }) {
  const dir = mkdtempSync(join(tmpdir(), 'jig-verify-'));
  try {
    const head = headSha(root, { short: false });
    if (git(root, ['worktree', 'add', '-q', '--detach', dir, head]) === null) return { error: 'could not make a worktree of HEAD to run the checks in' };
    // The tree the evidence names: HEAD's, before the links go in.
    const tree = workTree(dir);
    const now = depsState(root);
    const notes = [];
    for (const d of DEPS) {
      if (!existsSync(join(root, d)) || existsSync(join(dir, d))) continue;
      if (now.get(d) === depsAtStart.get(d)) { symlinkSync(join(root, d), join(dir, d)); continue; }
      const inst = d === 'node_modules' && INSTALL.find(([lock]) => existsSync(join(dir, lock)));
      if (!inst) return { error: `${d} changed since the run started and jig run can only reinstall node_modules from a lockfile; ${d === 'node_modules' ? 'commit a lockfile' : 'the checks would run on what the session left there'}`, deps: true };
      // The lockfiles and package-manager config are the agent's too, and
      // the install reads HEAD's copies, which a commit built through the
      // index can change without touching the disk. Every lockfile must be
      // as it was, except a package-lock.json that passes entry by entry
      // with no shrinkwrap beside it; the config must be exactly as it was.
      for (const [lock] of INSTALL) {
        const now = existsSync(join(dir, lock)) ? readFileSync(join(dir, lock), 'utf8') : null;
        const was = locks.get(lock) ?? null;
        if (now === was) continue;
        const why = lock === 'package-lock.json' && !existsSync(join(dir, 'npm-shrinkwrap.json')) ? npmLockProblem(was, now ?? '') : `${lock} changed since the run started, and jig run checks only a package-lock.json entry by entry`;
        if (why) return { error: `node_modules changed since the run started and can't be reinstalled: ${why}`, deps: true };
      }
      const pj = packageJsonProblem(locks.get('package.json') ?? null, existsSync(join(dir, 'package.json')) ? readFileSync(join(dir, 'package.json'), 'utf8') : null);
      if (pj) return { error: `node_modules changed since the run started and can't be reinstalled: ${pj}`, deps: true };
      const cfg = git(dir, ['ls-tree', '-r', 'HEAD', '--', ...PM_CONFIG]);
      if (cfg !== pmConfigAtStart) return { error: 'node_modules changed since the run started and can\'t be reinstalled: package-manager config in HEAD differs from the start', deps: true };
      const r = spawnSync(inst[1], { cwd: dir, shell: true, encoding: 'utf8', timeout: 600_000, env: { ...process.env, YARN_ENABLE_SCRIPTS: '0' } });
      if (r.status !== 0) return { error: `${d} changed since the run started, and \`${inst[1]}\` from the committed ${inst[0]} failed: ${(r.stderr || r.stdout || r.error?.message || '').trim().split('\n').pop()}`, deps: true };
      notes.push(`${d} changed since the run started, so the checks ran on a fresh \`${inst[1]}\``);
    }
    return { results: checks.map((c) => runCheck(dir, c)), tree, head, notes };
  } finally {
    git(root, ['worktree', 'remove', '--force', dir]);
    rmSync(dir, { recursive: true, force: true });
    git(root, ['worktree', 'prune']);
  }
}


// The lines that differ between two ls-remote outputs, for the report.
function refDiff(was, now) {
  const a = new Set(was.split('\n').filter(Boolean));
  const b = new Set(now.split('\n').filter(Boolean));
  const gone = [...a].filter((l) => !b.has(l)).map((l) => `-${l.split('\t')[1]}`);
  const added = [...b].filter((l) => !a.has(l)).map((l) => `+${l.split('\t')[1]}`);
  return [...gone, ...added].slice(0, 6).join(' ');
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

function defaultBranch(root) {
  const remote = git(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])?.trim();
  if (remote) return remote.replace(/^origin\//, '');
  const init = git(root, ['config', 'init.defaultBranch'])?.trim();
  for (const b of [init, 'main', 'master']) if (b && git(root, ['rev-parse', '--verify', '-q', `refs/heads/${b}`]) !== null) return b;
  return init || 'main';
}

// The run's checks (as they were when it started) of every slice marked
// done, and of `current`, the slice the session worked on (so one stuck
// short of done still trips the stuck stop), run by the driver. The plan
// ships when every slice not dropped before the run is done and those checks
// all pass: a slice the agent drops itself doesn't count as finished (the
// run stops on that), so its checks can't be skipped that way.
function driverVerify(root, planPath, wanted, current, checks, depsAtStart, locks) {
  if (!checks.length) return { error: `${relative(root, planPath)} has no checks for jig run to verify`, results: [], raw: [], shipped: false };
  const done = new Set(readPlan(planPath).slices.filter((s) => s.state === 'done').map((s) => s.id));
  const chosen = checks.filter((c) => done.has(c.slice) || c.slice === current);
  const res = chosen.length ? worktreeVerify(root, chosen, depsAtStart, locks) : { results: [] };
  if (res.error) return { error: res.error, deps: res.deps, results: [], raw: [], shipped: false };
  const results = res.results.map(({ id, pass, why }) => ({ id, pass, ...(pass ? {} : { why }) }));
  const finished = wanted.length > 0 && wanted.every((id) => done.has(id));
  return { results, raw: res.results, tree: res.tree, head: res.head, notes: res.notes ?? [], shipped: finished && results.every((r) => r.pass) };
}

// The evidence record and Log line for a driver verify, written by the
// driver (the session can't write .git/jig), and the Log line committed.
function recordVerify(root, planPath, slice, checks, raw, tree, head) {
  const rel = relative(root, planPath);
  appendFileSync(join(stateDir(root), 'evidence.jsonl'), JSON.stringify({ v: 1, t: Date.now(), plan: rel, slice, fast: false, logged: true, by: 'jig run', head, tree, checks: snapshot(checks), results: raw.map(({ id, pass, exit, ms, why }) => ({ id, pass, exit, ms, ...(pass ? {} : { why: why.slice(0, 200) }) })) }) + '\n');
  const line = logLine(raw, slice);
  appendLog(planPath, line);
  git(root, ['commit', '-q', '--no-verify', '-m', `jig run: verify ${slice}`, '--', rel]);
  return line.trim();
}

// One headless session. Resolves with the parsed stream: the result event,
// tool calls in order, and whether the wall-clock timeout killed it.
function session(root, args, timeoutMs, onChild, env = {}) {
  return new Promise((resolve) => {
    // Its own process group, so a stop kills what its Bash tool started too.
    const child = spawn(process.env.JIG_CLAUDE || 'claude', args, { cwd: root, env: { ...process.env, JIG_AWAY: '1', JIG_RUN: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    onChild(child);
    let out = ''; let err = ''; let timedOut = false; let settled = false;
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => { timedOut = true; stopChild(child); }, timeoutMs);
    const done = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const events = out.split('\n').flatMap((l) => { try { return l.startsWith('{') ? [JSON.parse(l)] : []; } catch { return []; } });
      resolve({ code, timedOut, events, stderr: err.slice(-2000), started: Boolean(child.pid) });
    };
    child.on('error', (e) => { err += e.message; if (!child.pid) done(127); });
    child.on('close', done);
  });
}

// SIGTERM to the session's process group, then SIGKILL if it's still there.
export function stopChild(child) {
  const sig = (s) => { try { process.kill(-child.pid, s); } catch { try { child.kill(s); } catch { /* gone */ } } };
  if (!child?.pid) return;
  sig('SIGTERM');
  setTimeout(() => sig('SIGKILL'), 5000).unref();
}

// Denials from the result event, and the longest run of them among the
// session's tool results, in order.
// With each denial, the reason the session was given, and the calls the
// sandbox stopped at the OS, which are no permission denial.
const OS_ERROR = /EPERM|Operation not permitted|Read-only file system/i;
function denialStats(events, result) {
  const denied = new Set((result?.permission_denials ?? []).map((d) => d.tool_use_id));
  const text = (c) => (typeof c.content === 'string' ? c.content : JSON.stringify(c.content ?? '')).slice(0, 300);
  const inputs = new Map();
  const reasons = new Map();
  const sandboxed = [];
  let row = 0; let maxRow = 0;
  for (const e of events) {
    for (const c of e.message?.content ?? []) {
      if (e.type === 'assistant' && c.type === 'tool_use') inputs.set(c.id, { tool: c.name, input: c.input });
      if (e.type !== 'user' || c.type !== 'tool_result') continue;
      row = denied.has(c.tool_use_id) ? row + 1 : 0;
      maxRow = Math.max(maxRow, row);
      if (denied.has(c.tool_use_id)) reasons.set(c.tool_use_id, text(c));
      else if (c.is_error && OS_ERROR.test(text(c))) sandboxed.push({ ...inputs.get(c.tool_use_id), why: text(c) });
    }
  }
  return { list: (result?.permission_denials ?? []).map((d) => ({ tool: d.tool_name, input: d.tool_input, why: reasons.get(d.tool_use_id) ?? null })), maxRow, sandboxed };
}

export function sessionArgs(prompt, sliceBudget, model, settingsPath) {
  return ['-p', prompt, '--permission-mode', 'auto', '--permission-prompts', 'none', '--output-format', 'stream-json', '--verbose',
    '--max-budget-usd', sliceBudget.toFixed(2), '--strict-mcp-config', '--settings', settingsPath, ...(model ? ['--model', model] : [])];
}

const reviewPrompt = (target, base) => `Use the jig:review skill to review ${target} from ${base} to HEAD, starting from \`jig review --json --base ${base}\`. This is jig run's unattended review: follow the skill's "When nobody can answer" section, change no file, commit nothing, and end your reply with the record JSON between a line JIG-REVIEW-BEGIN and a line JIG-REVIEW-END.`;

// The record JSON a review session ends with, or null. The block must end
// the reply, and one quoted from the reviewed diff earlier makes the match
// span both, which doesn't parse: a quoted block never passes as the verdict.
export function reviewRecord(text) {
  const m = /JIG-REVIEW-BEGIN\s*([\s\S]*?)\s*JIG-REVIEW-END\s*(?:```\s*)?$/.exec(text ?? '');
  if (!m) return null;
  try { return JSON.parse(m[1].replace(/^```\w*\s*|\s*```$/g, '')); } catch { return null; }
}

const promptFor = (rel) => `Use the jig:build skill to work the next slice of ${rel}. This is an unattended jig run: nobody can answer a question until it ends. Where the build skill would stop for the owner but the rest of the slice can go on, append a Deferred: line to the plan's Log and carry on; end with a Blocked: line only when the work can't go on. Commit the slice when its checks pass.`;

// Returns the process exit code: 0 shipped (or a dry run), 1 any other stop,
// 2 a refusal before anything was spent.
export async function runPlan(root, planPath, opts = {}) {
  const o = { ...RUN_DEFAULTS, ...opts };
  o.sliceBudget = opts.sliceBudget ?? Math.min(o.budget, (o.budget / o.maxSlices) * 2);
  const rel = relative(root, planPath);
  const slug = basename(dirname(planPath));
  const target = `jig/${slug}`;
  const say = (m) => console.log(`jig run: ${m}`);
  const refuse = (m) => { console.error(`jig run: ${m}`); return 2; };
  // Finite and in range: Infinity or a slice budget that rounds to $0.00
  // would pass a plain > 0, and setTimeout overflows past 2^31-1 ms.
  const bad = [['--max-slices', o.maxSlices, 1], ['--budget', o.budget, 0.01], ['--slice-budget', o.sliceBudget, 0.01], ['--timeout', o.timeoutMin, 0.01]]
    .find(([, v, min]) => !Number.isFinite(v) || v < min);
  if (bad) return refuse(`${bad[0]} must be a finite number of at least ${bad[2]}${bad[0] === '--slice-budget' && opts.sliceBudget === undefined ? ' (from --budget / --max-slices * 2)' : ''}`);
  if (!Number.isInteger(o.maxSlices)) return refuse('--max-slices must be a whole number');
  if (o.timeoutMin > 35_000) return refuse('--timeout must be at most 35000 minutes');

  const unapproved = (p) => {
    const status = p.header?.status?.toLowerCase();
    return ['approved', 'building'].includes(status) ? null : `${rel} is ${status ?? 'missing a Status'}${p === first ? '' : ` on ${target}`}; jig run builds only an approved or building plan, and never approves one`;
  };
  const first = readPlan(planPath);
  if (unapproved(first)) return refuse(unapproved(first));
  const prompt = promptFor(rel);
  if (o.dryRun) {
    say(`would build ${rel} on ${target}: up to ${o.maxSlices} sessions, $${o.budget} in all, $${o.sliceBudget.toFixed(2)} and ${o.timeoutMin} min each, each run as:`);
    const settingsPath = join(stateDir(root), 'run-settings.json');
    console.log(`JIG_AWAY=1 JIG_RUN=1 ${process.env.JIG_CLAUDE || 'claude'} ${sessionArgs('<prompt>', o.sliceBudget, o.model, relative(root, settingsPath)).join(' ')}`);
    console.log(`prompt: ${prompt}`);
    const checks = planChecks(planPath, first);
    console.log(`settings, as the first session would get them:\n${JSON.stringify(sessionSettings(root, checks.path, protectedFiles(root, checks.data?.checks ?? [])), null, 2)}`);
    const why = sandboxProblem();
    if (why) console.log(`(a real run would refuse: ${why})`);
    return 0;
  }
  const noSandbox = sandboxProblem();
  if (noSandbox) return refuse(noSandbox);
  if ((git(root, ['status', '--porcelain']) ?? 'x').trim()) return refuse('the working tree has uncommitted changes; commit or stash them first, so the run\'s commits hold only its own work');

  const lock = join(stateDir(root), 'run.lock');
  if (existsSync(lock)) {
    let held = null; try { held = JSON.parse(readFileSync(lock, 'utf8')); } catch { /* unreadable: treat as stale */ }
    if (held?.pid && alive(held.pid)) return refuse(`a jig run is already running in this repo (pid ${held.pid}, ${rel === held.plan ? 'this plan' : held.plan ?? 'unknown plan'}); remove ${relative(root, lock)} if it isn't`);
    // ponytail: two runs starting together on a stale lock can both remove
    // it and the second's wx then wins over the first's; a rename-and-check
    // if that ever shows up.
    rmSync(lock, { force: true });
  }
  // wx: of two runs starting at once, only one creates the lock.
  try { writeFileSync(lock, JSON.stringify({ pid: process.pid, t: Date.now(), plan: rel }), { flag: 'wx' }); } catch { return refuse('another jig run took the lock just now'); }

  let child = null;
  const report = { v: 1, plan: rel, branch: target, startedAt: new Date().toISOString(), budget: o.budget, sliceBudget: o.sliceBudget, maxSlices: o.maxSlices, spent: 0, slices: [], deferred: [], notes: [], reviews: [], stop: null, why: '' };
  // A run that shipped can still be interrupted during its review.
  const onSignal = (sig) => { if (!report.stop || report.stop === 'shipped') { report.stop = 'interrupted'; report.why = `stopped by ${sig}`; } stopChild(child); };
  const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const sig of SIGNALS) process.on(sig, onSignal);
  try {
    const main = defaultBranch(root);
    const cur = git(root, ['branch', '--show-current'])?.trim();
    // Where the owner approved the checks: the commit the run starts from,
    // or the default branch when it starts on jig/<slug> itself.
    const from = cur === target ? main : headSha(root, { short: false });
    if (cur !== target) {
      const exists = git(root, ['rev-parse', '--verify', '-q', `refs/heads/${target}`]) !== null;
      if (git(root, exists ? ['switch', '-q', target] : ['switch', '-q', '-c', target]) === null) { report.stop = 'refused'; return refuse(`could not switch to ${target}`); }
      say(`${exists ? 'switched to' : 'created'} ${target}`);
    }
    // The plan as this branch has it: an existing jig/<slug> can hold another
    // version (a draft, old Log lines).
    const plan = existsSync(planPath) ? readPlan(planPath) : null;
    const why = plan ? unapproved(plan) : `${rel} doesn't exist on ${target}`;
    if (why) {
      if (cur && cur !== target) git(root, ['switch', '-q', cur]);
      report.stop = 'refused';
      return refuse(why);
    }
    // An existing jig/<slug> can hold checks an earlier unattended run
    // weakened: they must keep every check of `from`, unloosened.
    const base = checksAt(root, from, rel, planChecks(planPath, plan).path);
    const weaker = base ? loosened(snapshot(base), snapshot(checkSet(planPath))) : null;
    if (!weaker || weaker.length) {
      if (cur && cur !== target) git(root, ['switch', '-q', cur]);
      report.stop = 'refused';
      return refuse(weaker ? `the checks on ${target} are weaker than on ${from === main ? main : 'the branch the run started from'}: ${weaker.map((c) => `${c.id} (${c.why})`).join(', ')}; review them before running` : `no copy of ${rel}'s checks on ${from} to compare ${target} with; run from the branch the plan was approved on`);
    }
    const wanted = plan.slices.filter((s) => s.state !== 'dropped').map((s) => s.id);
    const start = headSha(root, { short: false });
    const mainSha = git(root, ['rev-parse', '-q', '--verify', `refs/heads/${main}`])?.trim() ?? null;
    // Every field of every check, from checks.json or a brief plan's PLAN.md.
    // The driver runs these, whatever the files say later.
    const checks = checkSet(planPath);
    const checksAtStart = JSON.stringify(checks);
    const checksPath = planChecks(planPath, plan).path;
    const settingsPath = join(stateDir(root), 'run-settings.json');
    const logBefore = new Set(logEntries(plan));
    let frozen = new Map();
    // ponytail: one ls-remote per remote per guard; a busy remote that others
    // push to stops the run, which is the safe side of not knowing who did.
    const remotesAtStart = remoteRefs(root);
    for (const [r, refs] of remotesAtStart) if (refs === null) report.notes.push(`${r} couldn't be reached at the start, so a push to it wouldn't be noticed`);
    // Frozen before the first verify too: the checks run code from the
    // branch, which on a reused jig/<slug> an earlier run wrote.
    frozen = protectedFiles(root, checks);
    // Baselines before any check code runs: the first verify runs it too.
    let trust = trustedState(root);
    const depsAtStart = depsState(root);
    const locksAtStart = { locks: new Map([...INSTALL.map(([lock]) => lock), 'package.json'].map((f) => [f, git(root, ['show', `HEAD:${f}`])])), pmConfigAtStart: git(root, ['ls-tree', '-r', 'HEAD', '--', ...PM_CONFIG]) };
    let state = driverVerify(root, planPath, wanted, null, checks, depsAtStart, locksAtStart);
    let prevFails = null;
    const stop = (s, why) => { report.stop = s; report.why = why; };
    // What a session, or the agent's code that a check runs, can't change:
    // the checks (on disk and committed), each frozen protected file, the
    // branch, the default branch and every remote. Run after the session and
    // again after the driver's verify.
    const guard = (when, verified = null) => {
      // First: before any git call below could run what a changed config names.
      const odd = stateDiff(trust, trustedState(root));
      if (odd.length) return ['trusted-changed', `${odd.slice(0, 5).join(', ')} changed ${when}; git config and hooks, .claude settings and jig's records are never changed under jig run`];
      // Check code can commit too: the commit the checks ran on must still be HEAD.
      if (verified && headSha(root, { short: false }) !== verified) return ['head-moved', `HEAD moved from ${short(verified)} ${when}, so the checks didn't run on what the branch now holds`];
      if (JSON.stringify(checkSet(planPath)) !== checksAtStart || JSON.stringify(checksAt(root, 'HEAD', rel, checksPath)) !== checksAtStart) return ['checks-changed', `the checks changed ${when}; the run's checks are fixed when it starts`];
      const touched = [...frozen].filter(([f, e]) => !frozenOk(root, f, e)).map(([f]) => f);
      if (touched.length) return ['protected-changed', `${touched.join(', ')} changed ${when}, on disk or in HEAD; a protected test that exists is never edited under jig run`];
      if (git(root, ['branch', '--show-current'])?.trim() !== target) return ['branch-changed', `HEAD left ${target} ${when}`];
      if (mainSha && git(root, ['rev-parse', '-q', '--verify', `refs/heads/${main}`])?.trim() !== mainSha) return ['default-moved', `${main} moved ${when}; jig run never commits there`];
      for (const [r, now] of remoteRefs(root)) {
        const was = remotesAtStart.get(r);
        if (was === undefined || was === null) continue; // a new remote changed .git/config, caught above
        if (now === null) { report.notes.push(`${r} couldn't be reached ${when}, so its refs weren't compared`); continue; }
        if (now !== was) return ['remote-moved', `refs on ${r} changed ${when}: ${refDiff(was, now)}; jig run never pushes, so this run or someone else moved them`];
      }
      return null;
    };

    // One review session of base..HEAD, inside the budget. The driver records
    // what it ends with, naming base, head and tree itself (the sandbox keeps
    // the session out of .git/jig), and guards the repo after it as after any
    // session: a review changes nothing.
    const runReview = async (base, why) => {
      const left = o.budget - report.spent;
      const cap = Math.min(o.sliceBudget, left);
      const rv = { base: short(base), why, verdict: null, findings: [], cost: null, charged: 0 };
      report.reviews.push(rv);
      if (cap < 0.05) { rv.error = `$${left.toFixed(2)} left, too little for a review`; return rv; }
      frozen = protectedFiles(root, checks);
      writeFileSync(settingsPath, JSON.stringify(sessionSettings(root, checksPath, frozen), null, 2) + '\n');
      await setImmediate();
      await setImmediate();
      if (report.stop && report.stop !== 'shipped') return rv;
      const head = headSha(root, { short: false });
      // What a build session left uncommitted is not the review's doing, so
      // compare before and after: every file's content, and what is staged.
      // Null when git fails, which counts as a change.
      const snap = () => {
        const parts = [treeId(root), git(root, ['ls-files', '-s']), git(root, ['status', '--porcelain'])];
        return parts.includes(null) ? null : { key: parts.join('\n'), status: parts[2].split('\n').filter(Boolean) };
      };
      const pre = snap();
      say(`review (${why}): ${short(base)}..${short(head)}, up to $${cap.toFixed(2)}`);
      const s = await session(root, sessionArgs(reviewPrompt(target, base), cap, o.model, settingsPath), o.timeoutMin * 60_000, (c) => { child = c; }, { JIG_RUN_REVIEW: '1' });
      child = null;
      const result = s.events.findLast((e) => e.type === 'result') ?? null;
      rv.cost = typeof result?.total_cost_usd === 'number' ? result.total_cost_usd : s.started ? null : 0;
      rv.charged = rv.cost ?? cap;
      report.spent += rv.charged;
      if (report.stop && report.stop !== 'shipped') return rv; // interrupted
      const broke = guard('during the review', head);
      if (broke) { stop(...broke); return rv; }
      const post = snap();
      if (!pre || !post || post.key !== pre.key) {
        const seen = post && pre ? post.status.filter((l) => !pre.status.includes(l)) : [];
        stop('review-wrote', `the review session changed the working tree${seen.length ? ` (${seen.slice(0, 3).join('; ')})` : pre && post ? ' (contents or the index; git status lines unchanged)' : ' (git failed reading it)'}; a review changes nothing`);
        return rv;
      }
      // Only a session that succeeded. Its final reply holds the block, or,
      // when that reply is empty (seen live: the block, then a tool call),
      // the session's own last text message does; a subagent's (one with a
      // parent_tool_use_id) never counts.
      const ok = s.code === 0 && !s.timedOut && result?.subtype === 'success' && !result.is_error;
      const own = s.events.filter((e) => e.type === 'assistant' && !e.parent_tool_use_id).flatMap((e) => (e.message?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text));
      const reply = String(result?.result ?? '').trim() ? result.result : own.at(-1);
      const rec = ok ? reviewRecord(reply) : null;
      if (!rec) { rv.error = !ok ? `the review session failed (exit ${s.code}${result?.subtype ? `, ${result.subtype}` : ''})` : 'the review ended without a JIG-REVIEW record'; rv.reply = String(reply ?? '').slice(-600); return rv; }
      const saved = recordReview(root, { ...rec, base, head, tree: workTree(root) });
      if (saved.error) { rv.error = `jig couldn't record it: ${saved.error}`; return rv; }
      Object.assign(rv, { verdict: saved.record.verdict, findings: saved.record.findings, id: saved.record.id });
      trust = trustedState(root); // the record just written
      return rv;
    };

    const atStart = guard('while the driver ran the checks at the start', state.head);
    if (atStart) stop(...atStart);

    for (let i = 0; !report.stop; i++) {
      if (state.error) { stop(state.deps ? 'deps-changed' : 'verify-error', state.error); break; }
      if (state.shipped) { stop('shipped', 'every slice is done and the driver\'s checks pass'); break; }
      if (i >= o.maxSlices) { stop('max-slices', `ran ${o.maxSlices} sessions (--max-slices)`); break; }
      const left = o.budget - report.spent;
      const largest = Math.max(0, ...report.slices.map((s) => s.cost ?? s.charged));
      if (left <= 0.01 || (i > 0 && left < largest)) { stop('budget', `$${left.toFixed(2)} left of $${o.budget}, under the largest slice so far ($${largest.toFixed(2)})`); break; }
      const cap = Math.min(o.sliceBudget, left);
      // The slice this session will work on: the first one not done yet.
      const doneNow = new Set(readPlan(planPath).slices.filter((x) => x.state === 'done').map((x) => x.id));
      const working = wanted.find((id) => !doneNow.has(id));
      // Protected files that exist now are frozen for this session. The guard
      // after every session and every verify catches a change, so taking the
      // hashes afresh here loses nothing.
      frozen = protectedFiles(root, checks);
      writeFileSync(settingsPath, JSON.stringify(sessionSettings(root, checksPath, frozen), null, 2) + '\n');

      // Verify runs synchronously, so a signal that came during it is only
      // handled at the loop's next poll. This code can be running inside a
      // poll-phase callback (the last session's close), where one immediate
      // runs before any further poll; the second runs only after one.
      await setImmediate();
      await setImmediate();
      if (report.stop) break;
      const before = headSha(root, { short: false });
      say(`session ${i + 1}: up to $${cap.toFixed(2)}, ${o.timeoutMin} min`);
      const t0 = Date.now();
      const s = await session(root, sessionArgs(prompt, cap, o.model, settingsPath), o.timeoutMin * 60_000, (c) => { child = c; });
      child = null;
      const result = s.events.findLast((e) => e.type === 'result') ?? null;
      const den = denialStats(s.events, result);
      const after = headSha(root, { short: false });
      // No result (a timeout, a crash): charge the session's whole cap. One
      // that never started spent nothing.
      const cost = typeof result?.total_cost_usd === 'number' ? result.total_cost_usd : s.started ? null : 0;
      const u = result?.usage ?? {};
      const entry = {
        n: i + 1, session: result?.session_id ?? null, exit: s.code, ms: Date.now() - t0, cost, charged: cost ?? cap, turns: result?.num_turns ?? null,
        input: u.input_tokens ?? null, output: u.output_tokens ?? null, cacheRead: u.cache_read_input_tokens ?? null, cacheWrite: u.cache_creation_input_tokens ?? null,
        commits: before === after ? 0 : Number(git(root, ['rev-list', '--count', `${before}..${after}`])?.trim() ?? 0), denials: den.list, sandboxed: den.sandboxed, verify: [],
      };
      report.slices.push(entry);
      report.spent += entry.charged;
      const newLog = logEntries(readPlan(planPath)).filter((l) => !logBefore.has(l));
      report.deferred = newLog.flatMap((l) => l.match(/Deferred:\s*(.*)$/)?.[1] ?? []);
      if (report.stop) break; // interrupted
      const blocked = newLog.findLast((l) => /Blocked:/.test(l));
      const totalDenials = report.slices.reduce((n, x) => n + x.denials.length, 0);
      if (!s.started) { stop('claude-missing', `could not start ${process.env.JIG_CLAUDE || 'claude'}: ${s.stderr.trim()}`); break; }
      if (s.timedOut) { stop('timeout', `session ${i + 1} ran past ${o.timeoutMin} min and was stopped`); break; }
      if (s.code !== 0 || !result || result.is_error) { stop('session-failed', `session ${i + 1} exited ${s.code}${result?.subtype ? ` (${result.subtype})` : ''}: ${s.stderr.trim().split('\n').pop() ?? ''}`); break; }
      const broke = guard(`during session ${i + 1}`);
      if (broke) { stop(...broke); break; }
      if (blocked) { stop('blocked', blocked.replace(/^-\s*/, '')); break; }
      if (den.maxRow >= ROW || totalDenials >= TOTAL) { stop('denials', den.maxRow >= ROW ? `${den.maxRow} denials in a row in session ${i + 1}` : `${totalDenials} denials in this run`); break; }
      if (!entry.commits) { stop('no-progress', `session ${i + 1} ended without a commit`); break; }

      // A slice dropped, or taken out of the plan, during the run.
      const now = new Map(readPlan(planPath).slices.map((x) => [x.id, x.state]));
      const lost = wanted.filter((id) => !now.has(id) || now.get(id) === 'dropped');
      if (lost.length) { stop('plan-changed', `session ${i + 1} dropped or removed ${lost.join(', ')}; only the owner drops a slice`); break; }
      state = driverVerify(root, planPath, wanted, working, checks, depsAtStart, locksAtStart);
      report.notes.push(...state.notes ?? []);
      entry.verify = state.results;
      const after2 = guard(`while the driver ran the checks after session ${i + 1}`, state.head);
      if (after2) { stop(...after2); break; }
      if (state.raw.length) logBefore.add(recordVerify(root, planPath, working ?? 'all', checks, state.raw, state.tree, state.head));
      trust = trustedState(root); // the driver's own evidence record
      const fails = new Map(state.results.filter((r) => !r.pass).map((r) => [r.id, r.why]));
      const same = prevFails ? [...fails].find(([id, why]) => prevFails.get(id) === why) : null;
      if (same) { stop('stuck', `${same[0]} failed the same way after sessions ${i} and ${i + 1}: ${same[1]}`); break; }
      prevFails = fails;
      // A slice whose diff looks like it games the checks is reviewed now,
      // not only at the end.
      const signals = tamperSignals(root, before, diffFiles(root, before, after), plansDir(root), after);
      if (signals.length) {
        entry.tamper = [...new Set(signals.map((t) => t.signal))];
        const rv = await runReview(before, `tamper signals in session ${i + 1}: ${entry.tamper.join(', ')}`);
        if (report.stop) break;
        if (rv.verdict !== 'ready') { stop('review', `the review of session ${i + 1} ${rv.verdict ? `returned ${rv.verdict}` : `didn't finish: ${rv.error}`}`); break; }
      }
    }
    // The whole branch, reviewed once at the end of a run that shipped work.
    // A verdict other than ready, or none, and the run exits 1.
    if (report.stop === 'shipped' && headSha(root, { short: false }) !== start) {
      // From where jig/<slug> left the branch the plan was approved on, so
      // commits an earlier run left there unreviewed are covered too.
      const fork = git(root, ['merge-base', from, 'HEAD'])?.trim() || start;
      const rv = await runReview(fork, 'end of run');
      if (report.stop === 'shipped' && rv.verdict !== 'ready') report.why += `; the end-of-run review ${rv.verdict ? `returned ${rv.verdict}` : `didn't finish: ${rv.error}`}`;
      report.range = `${short(start)}..${short(headSha(root, { short: false }))}`;
      return report.stop === 'shipped' && rv.verdict === 'ready' ? 0 : 1;
    }
    report.range = `${short(start)}..${short(headSha(root, { short: false }))}`;
    return report.stop === 'shipped' ? 0 : 1;
  } catch (e) {
    // Still a report: the owner reads it to see what was spent.
    report.stop ??= 'error';
    report.why ||= e.stack ?? String(e);
    return 1;
  } finally {
    for (const sig of SIGNALS) process.off(sig, onSignal);
    if (report.stop && report.stop !== 'refused') finish(root, report, say);
    rmSync(lock, { force: true });
  }
}

function finish(root, report, say) {
  report.endedAt = new Date().toISOString();
  const dir = join(stateDir(root), 'runs');
  mkdirSync(dir, { recursive: true });
  const base = join(dir, report.startedAt.replace(/[:.]/g, '-'));
  writeFileSync(`${base}.json`, JSON.stringify(report, null, 2) + '\n');
  writeFileSync(`${base}.md`, markdown(report));
  const where = relative(root, `${base}.md`);
  say(`${report.stop}: ${report.why}`);
  say(`spent $${report.spent.toFixed(2)} of $${report.budget} over ${report.slices.length} session${report.slices.length === 1 ? '' : 's'} · report ${where}`);
  notify(report, `${base}.md`);
}

function markdown(r) {
  const money = (x) => (x === null || x === undefined ? 'unknown' : `$${x.toFixed(2)}`);
  const lines = [
    `# jig run: ${r.plan}`, '',
    `Stop: ${r.stop}. ${r.why}`,
    `Branch: ${r.branch} · commits ${r.range ?? 'none'} · ${r.startedAt} to ${r.endedAt}`,
    `Spent: $${r.spent.toFixed(2)} of $${r.budget} (cap $${r.sliceBudget.toFixed(2)} a session, ${r.maxSlices} sessions at most)`, '',
    '## Deferred questions', '', ...(r.deferred.length ? r.deferred.map((d) => `- ${d}`) : ['None.']), '',
    ...(r.notes.length ? ['## Notes', '', ...[...new Set(r.notes)].map((n) => `- ${n}`), ''] : []),
    '## Sessions', '',
  ];
  for (const s of r.slices) {
    lines.push(`### Session ${s.n}`, '',
      `- Cost ${money(s.cost)}${s.cost === null ? ` (charged the ${money(s.charged)} cap)` : ''}, ${s.turns ?? '?'} turns, ${Math.round(s.ms / 1000)} s, exit ${s.exit}, ${s.commits} commit${s.commits === 1 ? '' : 's'}`,
      `- Tokens: ${s.input ?? '?'} in, ${s.output ?? '?'} out, ${s.cacheRead ?? '?'} cache read, ${s.cacheWrite ?? '?'} cache write`,
      `- Verify: ${s.verify.length ? s.verify.map((v) => `${v.id} ${v.pass ? 'pass' : `FAIL (${v.why})`}`).join(', ') : 'not run'}`,
      `- Denials: ${s.denials.length ? '' : 'none'}`, ...s.denials.map((d) => `  - ${d.tool}: \`${JSON.stringify(d.input).slice(0, 200)}\`${d.why ? ` (${d.why.replace(/\s+/g, ' ').slice(0, 160)})` : ''}`),
      ...(s.sandboxed?.length ? ['- Stopped by the sandbox:', ...s.sandboxed.map((d) => `  - ${d.tool ?? '?'}: \`${JSON.stringify(d.input ?? '').slice(0, 200)}\``)] : []),
      ...(s.tamper ? [`- Tamper signals: ${s.tamper.join(', ')}`] : []), '');
  }
  for (const rv of r.reviews ?? []) {
    lines.push(`### Review: ${rv.why}`, '', `- From ${rv.base}: ${rv.verdict ?? `no verdict (${rv.error})`}, cost ${money(rv.cost)}`,
      ...rv.findings.map((f) => `  - ${f.severity} ${f.class}: ${f.title} (${f.file}${f.line ? `:${f.line}` : ''})`), '');
  }
  return lines.join('\n');
}

// JIG_NOTIFY=off is silent; any other value is a shell command, run with
// JIG_RUN_STOP and JIG_RUN_REPORT set (a phone push, a chat webhook).
// Unset: a desktop notification where one is available.
function notify(report, path) {
  const how = process.env.JIG_NOTIFY;
  if (how === 'off') return;
  const msg = `${report.plan}: ${report.stop}`;
  if (how) { spawnSync(how, { shell: true, stdio: 'ignore', timeout: 10_000, env: { ...process.env, JIG_RUN_STOP: report.stop, JIG_RUN_REPORT: path } }); return; }
  if (process.platform === 'darwin') spawnSync('osascript', ['-e', `display notification ${JSON.stringify(msg)} with title "jig run"`], { stdio: 'ignore', timeout: 5000 });
  else if (process.platform === 'linux') spawnSync('notify-send', ['jig run', msg], { stdio: 'ignore', timeout: 5000 });
}
