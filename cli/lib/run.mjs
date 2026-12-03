// jig run: build an approved plan one fresh headless `claude -p` session per
// slice, on a local jig/<slug> branch, until the plan ships or a stop
// condition or cap ends it. The driver, not the agent, decides whether a
// slice passed: it runs the checks itself after every session. Every run
// writes a report to .git/jig/runs/ and notifies the owner.
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, relative, basename, dirname } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { git, headSha, stateDir } from './git.mjs';
import { readPlan } from './status.mjs';
import { logEntries } from './plan.mjs';
import { planChecks, briefChecks, snapshot, loosened } from './checks.mjs';
import { parsePlan } from './plan.mjs';
import { verifyPlan } from './verify.mjs';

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

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

function defaultBranch(root) {
  const remote = git(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])?.trim();
  if (remote) return remote.replace(/^origin\//, '');
  const init = git(root, ['config', 'init.defaultBranch'])?.trim();
  for (const b of [init, 'main', 'master']) if (b && git(root, ['rev-parse', '--verify', '-q', `refs/heads/${b}`]) !== null) return b;
  return init || 'main';
}

// The checks of every slice marked done, and of `current`, the slice the
// session worked on (so one stuck short of done still trips the stuck stop),
// run by the driver. The plan ships
// when every slice not dropped before the run is done and those checks all
// pass: a slice the agent drops itself doesn't count as finished (the run
// stops on that), so its checks can't be skipped that way.
function driverVerify(root, planPath, wanted, current) {
  const plan = readPlan(planPath);
  const done = new Set(plan.slices.filter((s) => s.state === 'done').map((s) => s.id));
  const loaded = planChecks(planPath, plan);
  const ids = (loaded.data?.checks ?? []).filter((c) => done.has(c.slice) || c.slice === current).map((c) => c.id);
  const res = ids.length ? verifyPlan(root, planPath, { ids }) : { results: [] };
  if (res.error) return { error: res.error, results: [], shipped: false };
  const results = res.results.map(({ id, pass, why }) => ({ id, pass, ...(pass ? {} : { why }) }));
  const finished = wanted.length > 0 && wanted.every((id) => done.has(id));
  return { results, shipped: finished && results.every((r) => r.pass) };
}

// One headless session. Resolves with the parsed stream: the result event,
// tool calls in order, and whether the wall-clock timeout killed it.
function session(root, args, timeoutMs, onChild) {
  return new Promise((resolve) => {
    // Its own process group, so a stop kills what its Bash tool started too.
    const child = spawn(process.env.JIG_CLAUDE || 'claude', args, { cwd: root, env: { ...process.env, JIG_AWAY: '1', JIG_RUN: '1' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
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
function denialStats(events, result) {
  const denied = new Set((result?.permission_denials ?? []).map((d) => d.tool_use_id));
  let row = 0; let maxRow = 0;
  for (const e of events) {
    if (e.type !== 'user') continue;
    for (const c of e.message?.content ?? []) {
      if (c.type !== 'tool_result') continue;
      row = denied.has(c.tool_use_id) ? row + 1 : 0;
      maxRow = Math.max(maxRow, row);
    }
  }
  return { list: (result?.permission_denials ?? []).map((d) => ({ tool: d.tool_name, input: d.tool_input })), maxRow };
}

export function sessionArgs(prompt, sliceBudget, model) {
  return ['-p', prompt, '--permission-mode', 'auto', '--permission-prompts', 'none', '--output-format', 'stream-json', '--verbose',
    '--max-budget-usd', sliceBudget.toFixed(2), '--strict-mcp-config', ...(model ? ['--model', model] : [])];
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
    console.log(`JIG_AWAY=1 JIG_RUN=1 ${process.env.JIG_CLAUDE || 'claude'} ${sessionArgs('<prompt>', o.sliceBudget, o.model).join(' ')}`);
    console.log(`prompt: ${prompt}`);
    return 0;
  }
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
  const report = { v: 1, plan: rel, branch: target, startedAt: new Date().toISOString(), budget: o.budget, sliceBudget: o.sliceBudget, maxSlices: o.maxSlices, spent: 0, slices: [], deferred: [], stop: null, why: '' };
  const onSignal = (sig) => { report.stop ??= 'interrupted'; report.why ||= `stopped by ${sig}`; stopChild(child); };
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
    const checksAtStart = JSON.stringify(checkSet(planPath));
    const logBefore = new Set(logEntries(plan));
    let state = driverVerify(root, planPath, wanted);
    let prevFails = null;
    const stop = (s, why) => { report.stop = s; report.why = why; };

    for (let i = 0; !report.stop; i++) {
      if (state.error) { stop('verify-error', state.error); break; }
      if (state.shipped) { stop('shipped', 'every slice is done and the driver\'s checks pass'); break; }
      if (i >= o.maxSlices) { stop('max-slices', `ran ${o.maxSlices} sessions (--max-slices)`); break; }
      const left = o.budget - report.spent;
      const largest = Math.max(0, ...report.slices.map((s) => s.cost ?? s.charged));
      if (left <= 0.01 || (i > 0 && left < largest)) { stop('budget', `$${left.toFixed(2)} left of $${o.budget}, under the largest slice so far ($${largest.toFixed(2)})`); break; }
      const cap = Math.min(o.sliceBudget, left);
      // The slice this session will work on: the first one not done yet.
      const doneNow = new Set(readPlan(planPath).slices.filter((x) => x.state === 'done').map((x) => x.id));
      const working = wanted.find((id) => !doneNow.has(id));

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
      const s = await session(root, sessionArgs(prompt, cap, o.model), o.timeoutMin * 60_000, (c) => { child = c; });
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
        commits: before === after ? 0 : Number(git(root, ['rev-list', '--count', `${before}..${after}`])?.trim() ?? 0), denials: den.list, verify: [],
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
      if (JSON.stringify(checkSet(planPath)) !== checksAtStart) { stop('checks-changed', `the checks changed during session ${i + 1}; the run's checks are fixed when it starts`); break; }
      if (git(root, ['branch', '--show-current'])?.trim() !== target) { stop('branch-changed', `session ${i + 1} left ${target}`); break; }
      if (mainSha && git(root, ['rev-parse', '-q', '--verify', `refs/heads/${main}`])?.trim() !== mainSha) { stop('default-moved', `${main} moved during session ${i + 1}; jig run never commits there`); break; }
      if (blocked) { stop('blocked', blocked.replace(/^-\s*/, '')); break; }
      if (den.maxRow >= ROW || totalDenials >= TOTAL) { stop('denials', den.maxRow >= ROW ? `${den.maxRow} denials in a row in session ${i + 1}` : `${totalDenials} denials in this run`); break; }
      if (!entry.commits) { stop('no-progress', `session ${i + 1} ended without a commit`); break; }

      // A slice dropped, or taken out of the plan, during the run.
      const now = new Map(readPlan(planPath).slices.map((x) => [x.id, x.state]));
      const lost = wanted.filter((id) => !now.has(id) || now.get(id) === 'dropped');
      if (lost.length) { stop('plan-changed', `session ${i + 1} dropped or removed ${lost.join(', ')}; only the owner drops a slice`); break; }
      state = driverVerify(root, planPath, wanted, working);
      entry.verify = state.results;
      const fails = new Map(state.results.filter((r) => !r.pass).map((r) => [r.id, r.why]));
      const same = prevFails ? [...fails].find(([id, why]) => prevFails.get(id) === why) : null;
      if (same) { stop('stuck', `${same[0]} failed the same way after sessions ${i} and ${i + 1}: ${same[1]}`); break; }
      prevFails = fails;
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
    '## Sessions', '',
  ];
  for (const s of r.slices) {
    lines.push(`### Session ${s.n}`, '',
      `- Cost ${money(s.cost)}${s.cost === null ? ` (charged the ${money(s.charged)} cap)` : ''}, ${s.turns ?? '?'} turns, ${Math.round(s.ms / 1000)} s, exit ${s.exit}, ${s.commits} commit${s.commits === 1 ? '' : 's'}`,
      `- Tokens: ${s.input ?? '?'} in, ${s.output ?? '?'} out, ${s.cacheRead ?? '?'} cache read, ${s.cacheWrite ?? '?'} cache write`,
      `- Verify: ${s.verify.length ? s.verify.map((v) => `${v.id} ${v.pass ? 'pass' : `FAIL (${v.why})`}`).join(', ') : 'not run'}`,
      `- Denials: ${s.denials.length ? '' : 'none'}`, ...s.denials.map((d) => `  - ${d.tool}: \`${JSON.stringify(d.input).slice(0, 200)}\``), '');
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
