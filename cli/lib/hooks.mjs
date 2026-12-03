// Hook entry points. Each reads the hook JSON on stdin and prints a hook
// response (or nothing). Rules, with reasons in docs/research/m0-spikes.md:
// - never return permissionDecision "allow": that would skip the user's prompts
// - never "ask" when nobody can answer (auto, dontAsk, bypassPermissions or
//   JIG_AWAY=1): deny with a reason to defer instead (docs/plans/away-mode)
// - never run repo-defined commands: checks.json is untrusted input
// - append short context, and don't repeat it
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync, lstatSync, readlinkSync, appendFileSync, realpathSync, accessSync, constants as fsc } from 'node:fs';
import { join, relative, isAbsolute, dirname, basename, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { repoRoot, stateDir, headSha, git } from './git.mjs';
import { activePlans, doingSlice, sliceTouch, statusSummary, plansDir } from './status.mjs';
import { loadChecks, planChecks, briefChecks, validateChecks, snapshot, loosened, applyEdit } from './checks.mjs';
import { evidence, workTree, readJsonl } from './verify.mjs';
import { parsePlan, logEntries, section } from './plan.mjs';
import { today } from './scaffold.mjs';

const off = (name) => {
  const v = (process.env.JIG_HOOKS_OFF ?? '').split(',').map((s) => s.trim());
  return v.includes('all') || v.includes(name);
};

function readStdin() {
  try { return JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { return {}; }
}

const emit = (obj) => process.stdout.write(JSON.stringify(obj));
const sid = (input) => String(input.session_id ?? 'nosession').replace(/[^\w.-]/g, '_');

function rootOf(input) {
  const cwd = input.cwd ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  return repoRoot(cwd) ?? cwd;
}

// Best effort: a state dir or file that can't be read or written (read-only
// .git, a full disk, a directory where the file goes) leaves the hook working
// from defaults. A throw here would drop the hook's ask or deny with it.
function sessionState(root, input) {
  let data = { editedAt: 0, warned: [] };
  let file = null;
  try {
    const dir = join(stateDir(root), 'sessions');
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    file = join(dir, `${sid(input)}.json`);
    if (existsSync(file)) data = { ...data, ...JSON.parse(readFileSync(file, 'utf8')) };
  } catch (e) { process.stderr.write(`jig: ignoring unreadable session state (${e.message})\n`); }
  const save = () => {
    if (!file) return;
    try { writeFileSync(file, JSON.stringify(data)); } catch (e) { process.stderr.write(`jig: could not save session state (${e.message})\n`); }
  };
  return { data, save };
}

// `a/b/` covers everything below a/b; `*` and `**` are simple wildcards.
export function pathMatches(rel, pattern) {
  if (pattern.endsWith('/')) return rel.startsWith(pattern);
  if (!/[*?]/.test(pattern)) return rel === pattern;
  const re = new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\u0000/g, '.*') + '$');
  return re.test(rel);
}

// The tree before this session changed anything, kept once: SessionStart also
// fires on resume and compact, and overwriting it would forget earlier changes.
// The PreToolUse hooks call this too (before their tool runs), for a session
// that started before any plan was active.
function keepStartTree(root, st) {
  if (st.data.startTree) return;
  const tree = workTree(root);
  if (tree) { st.data.startTree = tree; st.save(); }
}

export const NUDGE = 'jig: for any request to change code in this repo, invoke the jig:plan skill first, before reading or editing files. For a one-line fix it is a four-line plan in chat and adds little; for anything ambiguous or risky it catches what a direct start misses. Skip it only for questions, explanations, reviews, and debugging an error whose cause is unknown.';

export function sessionStart(input) {
  const root = rootOf(input);
  // The transcript path, kept so a review can read the builder's tool calls
  // locally (docs/evidence-schema.md). Only the path is stored, never content.
  if (typeof input.transcript_path === 'string' && repoRoot(root)) {
    const st = sessionState(root, input);
    if (st.data.transcript !== input.transcript_path) { st.data.transcript = input.transcript_path; st.save(); }
  }
  if (activePlans(root).length) keepStartTree(root, sessionState(root, input));
  // The commit the session started from, kept once (SessionStart also fires
  // on resume and compact): a review uses it to tie a transcript to a range.
  if (repoRoot(root)) {
    const st = sessionState(root, input);
    const head = st.data.startHead ? null : headSha(root, { short: false });
    if (head) {
      st.data.startHead = head;
      st.save();
    }
  }
  const parts = [];
  if (process.env.JIG_NUDGE !== 'off') parts.push(NUDGE);
  const status = statusSummary(root, { max: 2 });
  if (status.length) parts.push('Active jig plans (read the plan before continuing; use the jig:build skill to work the next slice):\n' + status.join('\n'));
  if (!parts.length) return null;
  return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: parts.join('\n\n') } };
}

// An ask, tagged with the gate that raised it (see observe mode in runHook).
const ask = (gate, reason) => ({ gate, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: reason } });
const block = (gate, reason) => ({ gate, decision: 'block', reason });

// Why an edit to an active plan's checks.json needs a person, or null.
// Fails closed: a result that doesn't parse or validate asks.
function frozenChange(checks, input) {
  const after = applyEdit(readFileSync(checks.path, 'utf8'), input.tool_name, input.tool_input ?? {});
  if (after === null) return 'is an edit jig could not apply to the current file, so it cannot tell what changes';
  let data;
  try { data = JSON.parse(after); } catch (e) { return `would leave invalid JSON (${e.message})`; }
  const problems = validateChecks(data);
  if (problems.length) return `would leave an invalid checks.json (${problems[0]})`;
  const loose = loosened(snapshot(checks.data.checks), snapshot(data.checks));
  return loose.length ? `loosens ${loose.map((l) => `${l.id} (${l.why})`).join('; ')}` : null;
}

// The same file, even when the path is spelled in another case (macOS and
// Windows filesystems ignore case) or reached through a symlink.
function sameFile(a, b) {
  try {
    const x = statSync(a); const y = statSync(b);
    return x.ino === y.ino && x.dev === y.dev;
  } catch { return a === b; } // a file that doesn't exist yet: compare paths
}

// A checks.json that may not exist yet: same resolved directory, file name
// compared without case (macOS and Windows ignore it).
function sameChecksPath(a, b) {
  if (basename(a).toLowerCase() !== basename(b).toLowerCase()) return false;
  const real = (d) => { try { return realpathSync(d).toLowerCase(); } catch { return d.toLowerCase(); } };
  return real(dirname(a)) === real(dirname(b));
}

// Rule files: what the agent and the reviewers are told. The Claude Code
// code-review post treats them, and CI workflows, as paths a person reads.
// Claude Code also reads CLAUDE.md and .claude/ below the root. Compared in
// lower case: on macOS and Windows `.CLAUDE/` is the same directory.
const pathParts = (rel) => rel.toLowerCase().split(/[\\/]/);
const isWorkflow = (rel) => pathParts(rel).slice(0, 2).join('/') === '.github/workflows';
const isRuleFile = (rel) => {
  const parts = pathParts(rel);
  return ['claude.md', 'review.md'].includes(parts[parts.length - 1]) || parts.slice(0, -1).includes('.claude') || isWorkflow(rel);
};
// Any case (Windows env names ignore it), or JIG followed by an escape.
const SWITCHES = /\bjig_(gates|hooks_off)\b|\bjig\\[xuU_]/i;

// The first switch in a file's text, decoding JSON so an escape can't hide one.
function switchesIn(text) {
  let s = text;
  try { s = JSON.stringify(JSON.parse(text)); } catch { /* not JSON: match the raw text */ }
  return s.match(SWITCHES)?.[0] ?? null;
}

// The path as git sees it. The directory part is resolved (nearest existing
// ancestor), so a file reached through a symlink of the repo (macOS /tmp and
// /private/tmp) maps to the same repo-relative path. The file name is kept as
// the edit spelled it: a symlink named CLAUDE.md is still a rule file.
function underRealDir(abs) {
  let dir = dirname(abs); const rest = [basename(abs)];
  while (!existsSync(dir) && dirname(dir) !== dir) { rest.unshift(basename(dir)); dir = dirname(dir); }
  try { return join(realpathSync(dir), ...rest); } catch { return abs; }
}

// A symlinked file is judged twice, by its own name and by its target, and
// the first ask wins: an edit through it changes the target.
export function preEdit(input) {
  const key = input.tool_input?.file_path !== undefined ? 'file_path' : 'notebook_path';
  const raw = input.tool_input?.[key];
  if (!raw) return guardPath(input);
  const root = rootOf(input);
  const given = isAbsolute(raw) ? raw : join(root, raw);
  const named = underRealDir(given);
  const hops = linkTargets(named);
  if (hops === null) return ask(undefined, `jig: ${relative(root, named)} is a symlink jig can't resolve (a loop or an unreadable link), so it can't tell what this edit would change.`);
  // Spellings to judge: resolved directories with the edit's file name, the
  // path exactly as given (keeps an in-repo directory link's name, such as a
  // linked .github/), and every hop of a symlink chain, including a target
  // that doesn't exist yet (a Write through a dangling link creates it).
  const paths = [...new Set([named, given, ...hops])];
  const at = (p) => ({ ...input, tool_input: { ...input.tool_input, [key]: p } });
  const asks = (o) => Boolean(o?.decision || o?.hookSpecificOutput?.permissionDecision);
  const outs = paths.map((p) => guardPath(at(p)));
  // An ask observe mode can't silence beats an enforced one, which beats an
  // observed one: whichever is returned is what runHook acts on.
  return outs.find((o) => asks(o) && !o.gate) ?? outs.find((o) => asks(o) && !observed(o.gate)) ?? outs.find(asks) ?? outs[0];
}

// The paths a symlink chain passes through, each under a real directory.
// [] when the path isn't a link; null when the chain can't be followed.
function linkTargets(p) {
  const out = [];
  let cur = p;
  for (let i = 0; i < 40; i++) {
    let st;
    try { st = lstatSync(cur); } catch { return out; } // missing: the chain ends here
    if (!st.isSymbolicLink()) return out;
    let to;
    try { to = readlinkSync(cur); } catch { return null; }
    cur = underRealDir(isAbsolute(to) ? to : join(dirname(cur), to));
    out.push(cur);
  }
  return null;
}

function guardPath(input) {
  const key = input.tool_input?.file_path !== undefined ? 'file_path' : 'notebook_path';
  const raw = input.tool_input?.[key];
  const root = rootOf(input);
  const abs = raw ? (isAbsolute(raw) ? raw : join(root, raw)) : null;
  const rel = abs ? relative(root, abs) : null;
  // Turning jig's gates off from a rule file always asks, and has no gate
  // name, so observe mode can't silence it. Judged on the whole file after
  // the edit: any change to a rule file that mentions a switch asks, so a
  // switch can't be assembled from existing text or have its value changed.
  if (rel && isRuleFile(rel)) {
    const before = existsSync(abs) ? readFileSync(abs, 'utf8') : '';
    const after = applyEdit(before, input.tool_name, input.tool_input ?? {});
    const added = after === null || after === before ? null : switchesIn(after);
    if (after === null || added) {
      return ask(undefined, after === null
        ? `jig: this edit to ${rel} can't be applied to the current file, so jig can't tell whether it turns jig's gates off. Re-read the file and retry, or approve if the edit is right.`
        : `jig: this edit to ${rel} mentions ${added}, which switches jig's gates off or into observe mode. That's the owner's call.`);
    }
  }
  const out = guardEdit(input);
  // A workflow edit keeps its own ask even when another gate on the same edit
  // (protects, freeze) is only being observed: log that one, ask for rules.
  if (rel && isWorkflow(rel) && out?.gate && observed(out.gate)) {
    observe(input, 'pre-edit', out.gate, out);
  } else if (out?.gate || !rel || !isRuleFile(rel)) return out;
  // CI workflows run with the repo's secrets and are rarely part of normal
  // work, so an edit asks (JIG_GATES=observe:rules turns it into a log entry).
  // CLAUDE.md, REVIEW.md and .claude/ are only logged: CLAUDE.md edits are
  // usually legitimate, and Claude Code already prompts for .claude/ writes.
  if (isWorkflow(rel)) {
    const a = ask('rules', `jig: ${rel} is a CI workflow. It runs in CI with the repo's secrets, so a person should read this change.`);
    const ctx = out?.gate ? null : out?.hookSpecificOutput?.additionalContext;
    if (ctx) a.hookSpecificOutput.additionalContext = ctx;
    return a;
  }
  observe(input, 'pre-edit', 'rules', ask('rules', `jig: ${rel} is a rule file (it tells agents or reviewers what to do). A person should read changes to it.`));
  return out;
}

function guardEdit(input) {
  const file = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  if (!file) return null;
  const root = rootOf(input);
  const abs = isAbsolute(file) ? file : join(root, file);
  const rel = relative(root, abs);
  if (rel.startsWith('..')) return null;
  const st = sessionState(root, input);
  st.data.editedAt = Date.now();
  st.save();

  const plans = activePlans(root);
  if (!plans.length) return null;
  for (const { path, plan } of plans) {
    const checks = loadChecks(path);
    // Fail closed on the one guard that protects files: if checks.json can't
    // be read or validated, we can't tell whether this file is protected.
    const problems = checks.exists ? (checks.error ? [checks.error] : validateChecks(checks.data)) : [];
    // A schema problem elsewhere (a bad `kind`) leaves `protects` readable, so
    // the checks below still run and only a protected file asks. Unreadable
    // `protects` still fails closed.
    const list = checks.data?.checks;
    const readable = !checks.error && Array.isArray(list) && list.every((c) => c && typeof c === 'object' && (c.protects === undefined || (Array.isArray(c.protects) && c.protects.every((x) => typeof x === 'string'))));
    // Editing checks.json while it's invalid has no trustworthy baseline to
    // compare against, so that edit asks whatever `protects` says.
    if (problems.length && (!readable || (checks.exists && sameFile(abs, checks.path)))) {
      return ask('protects', `jig: ${relative(root, checks.path)} is invalid (${problems[0]}), so jig can't tell whether ${rel} is a protected acceptance test. Fix checks.json with \`jig lint\`.`);
    }
    if (sameFile(abs, path)) {
      const after = applyEdit(readFileSync(path, 'utf8'), input.tool_name, input.tool_input ?? {});
      const to = after === null ? null : parsePlan(after).header?.status?.toLowerCase();
      if (after === null || !['approved', 'building'].includes(to)) {
        return ask('freeze', after === null
              ? `jig: this edit to ${rel} can't be applied to the current file, so jig can't tell whether it changes the plan's status. Re-read the file and retry, or approve if the edit is right.`
              : `jig: this edit sets ${rel} to Status: ${to ?? '(none)'}, which takes it out of the checks freeze and the slice hooks. Changing a plan's status is the owner's call.`);
      }
      // A brief plan's checks are its slices' Checks commands: the same
      // freeze as checks.json.
      if (!checks.exists && briefChecks(parsePlan(readFileSync(path, 'utf8'))).length) {
        const loose = loosened(snapshot(briefChecks(parsePlan(readFileSync(path, 'utf8')))), snapshot(briefChecks(parsePlan(after))));
        if (loose.length) return ask('freeze', `jig: this edit to ${rel} loosens ${loose.map((l) => `${l.id} (${l.why})`).join('; ')}. The plan is approved, so its Checks commands are frozen: add commands freely, but changing or removing one needs the owner's yes and a Log line.`);
      }
    }
    // A new checks.json beside a brief plan would replace its frozen Checks
    // commands without either freeze seeing it.
    if (!checks.exists && sameChecksPath(abs, checks.path) && briefChecks(plan).length) {
      return ask('freeze', `jig: creating ${relative(root, checks.path)} replaces the Checks commands in ${relative(root, path)}, which are frozen while the plan is approved. Changing a plan's checks is the owner's call; log it in the plan.`);
    }
    if (checks.exists && sameFile(abs, checks.path)) {
      const why = frozenChange(checks, input);
      if (why) {
        return ask('freeze', `jig: this edit to ${rel} ${why}. The plan is approved, so its checks are frozen: add checks or protected paths freely, but loosening one needs the owner's yes and a Log line.`);
      }
    }
    for (const c of checks.data?.checks ?? []) {
      if ((c.protects ?? []).some((p) => pathMatches(rel, p))) {
        return ask('protects', `jig: ${rel} is protected by check ${c.id} in ${relative(root, path)}. Acceptance tests come from the spec; edit one only when the spec changed, and log the decision in the plan.`);
      }
    }
  }
  // After the protection checks, so a problem here can't skip them.
  keepStartTree(root, st);
  if (rel.startsWith(`${plansDir(root)}/`) || rel.startsWith('docs/plans/')) return null;
  const doing = plans.map(({ path, plan }) => ({ path, slice: doingSlice(plan) })).find((x) => x.slice);
  if (!doing) return null;
  const touch = sliceTouch(doing.slice);
  if (!touch.length || touch.some((p) => pathMatches(rel, p))) return null;
  if (st.data.warned.includes(rel)) return null;
  st.data.warned.push(rel);
  st.save();
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      additionalContext: `jig: ${rel} is outside ${doing.slice.id}'s Touch list (${touch.join(', ')}). If the slice needs it, add it to Touch with a Log line; otherwise leave it for its own slice.`,
    },
  };
}

// Installers by ecosystem. Words may sit between the tool and its verb
// (`npm -g i`, `npm --registry=x i`, `yarn global add`, `pip --isolated
// install`), and npm's own spellings count (`in`, `isntall`). `first`: a
// runner (npx, dlx, exec) that fetches only its first argument.
const NPM_VERB = String.raw`(?:i|in|ins|inst|insta|instal|install|isnt|isnta|isntal|isntall|add)`;
// The subcommand that makes each tool a fetching runner.
const RUNNER_VERBS = { npm: ['exec', 'x'], bun: ['x'], pnpm: ['dlx'], yarn: ['dlx'] };
// `npm init <x>` and `<tool> create <x>` fetch and run create-<x>.
const CREATE_VERBS = { npm: ['init', 'create', 'innit'], pnpm: ['create'], yarn: ['create'], bun: ['create'] };
const INSTALLERS = [
  { re: new RegExp(String.raw`\b(npm|pnpm|yarn|bun)\b(?:\s+\S+)*?\s+${NPM_VERB}\b(.*)`), eco: 'npm', tool: 'install' },
  { re: /\b(bun)\s+a\b(.*)/, eco: 'npm' },
  { re: /\b(npm|pnpm|yarn|bun)\b(?:\s+\S+)*?\s+(?:init|innit|create)\b(.*)/, eco: 'npm', first: true, tool: CREATE_VERBS },
  { re: /\b(npx|bunx|pnpx)\b(.*)/, eco: 'npm', first: true },
  // Only the runners that fetch: `pnpm exec` and `yarn exec` run local bins.
  { re: /\b(npm|pnpm|yarn|bun)\b(?:\s+\S+)*?\s+(?:exec|x|dlx)\b(.*)/, eco: 'npm', first: true, tool: RUNNER_VERBS },
  { re: /\b(?:uvx|uv\s+tool\s+run|pipx\s+run)\b(.*)/, eco: 'pypi', first: true },
  { re: /\b(?:pip[\d.]*|python[\d.]*\s+-m\s+pip|uv\s+pip|uv\s+tool|pipx)\b(?:\s+\S+)*?\s+install\b(.*)/, eco: 'pypi' },
  { re: /\b(?:uv|poetry)\s+add\b(.*)/, eco: 'pypi' },
  { re: /\bcargo\s+(?:add|install)\b(.*)/, eco: 'crates' },
  { re: /\bgo\s+(?:get|install)\b(.*)/, eco: 'go' },
  { re: /\bgem\s+install\b(.*)/, eco: 'rubygems' },
  { re: /\bcomposer\s+(?:global\s+)?require\b(.*)/, eco: 'packagist' },
  { re: /\bbrew\s+(?:install|reinstall)\b(.*)/, eco: 'brew' },
  { re: /\b(?:conda|mamba|micromamba)\s+install\b(.*)/, eco: 'conda' },
  { re: /\bdeno\s+(?:add|install)\b(.*)/, eco: 'deno' },
  { re: /\bdotnet\s+add\s+(?:\S+\s+)?package\b(.*)/, eco: 'nuget' },
];

// npm-family subcommands that install nothing. Once one of these (or `--`)
// comes before the install verb, the verb is an argument: `npm test -- -t x`,
// `npm run build -- --filter add`. An unknown word keeps the scan, so a miss
// still asks.
const NOT_INSTALL = new Set(['run', 'run-script', 'rum', 'urn', 'test', 'tst', 't', 'start', 'stop', 'restart', 'why', 'explain', 'ls', 'list', 'll', 'la', 'view', 'info', 'show', 'outdated', 'audit', 'publish', 'pack', 'version', 'config', 'cache', 'help', 'search', 'doctor', 'prune', 'dedupe', 'fund', 'remove', 'rm', 'uninstall', 'un', 'unlink', 'bin', 'root', 'prefix', 'docs', 'repo', 'pkg', 'query']);

// The tool's subcommand: its first word that isn't a flag or a known flag's
// value. null when an unknown flag comes first (it could take a value, so the
// subcommand can't be told) and the old scan stands.
function subcommand(words, takes) {
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (takes.includes(w)) { i++; continue; }
    if (w.startsWith('-')) { if (w.includes('=') || ['-g', '--global', '-D', '-E', '-S', '-O', '-W', '--save-dev'].includes(w)) continue; return null; }
    return w;
  }
  return null;
}
// Whether this occurrence of a tool can be what the installer entry means:
// for installs, unless its subcommand installs nothing; for runners, only
// when its subcommand is that tool's fetching runner verb.
function toolMatches(kind, tool, words) {
  const sub = subcommand(words, TAKES_VALUE[tool] ?? []);
  if (kind === 'install') return sub === null || !NOT_INSTALL.has(sub);
  return sub === null || kind[tool].includes(sub);
}

// Commands that only print or search their arguments. A command made only of
// these, with no command substitution, can mention an install without
// running one: `grep -rn "pip install" .`, `git commit -m "npm i x"`. An
// allowlist on purpose (each denylist of shell features was bypassed): any
// other word, including a shell, xargs or eval after a pipe, keeps the scan.
const INERT = new Set(['grep', 'egrep', 'fgrep', 'rg', 'echo', 'printf', 'cat', 'head', 'tail', 'wc', 'ls']);
const INERT_GIT = new Set(['commit', 'log', 'grep', 'show', 'diff', 'status']);
const GIT_FLAG = /^(?:-(?:[mnaiqsFlwcE]+|\d+)|--(?:message|grep|oneline|stat|all|format|pretty|since|until|author|no-edit|amend|name-only|name-status|max-count|quiet|signoff|fixed-strings|ignore-case|line-number|count|files-with-matches|word-regexp|extended-regexp|short|porcelain|cached|staged)(?:=.*)?)$/;
export function inertCommand(cmd) {
  if (/\$\(|`|<\(|>\(/.test(cmd)) return false;
  if (/\$'/.test(cmd)) return false; // ANSI-C quoting: escapes jig doesn't decode
  return shellSegments(cmd).every((seg) => {
    // Quotes and backslashes removed, as the shell would: `""-O`, `\-O` and
    // `'-'O` are all -O.
    const w = seg.split(/\s+/).map((t) => t.replace(/['"\\]/g, ''));
    // Options that start a program: git grep's pager, rg's preprocessor and
    // hostname helper.
    // git takes abbreviated and grouped options (`--open-f`, `-nO`), so its
    // flags come from an allowlist too: anything else keeps the scan.
    // git and rg take options that start programs, so their segments must
    // be plain: outside simple quoted strings (no $ or backslash anywhere),
    // only a conservative character set. Anything else (expansion, escapes,
    // globs, unbalanced quotes) keeps the install scan. An allowlist: three
    // reviews in a row found a new character the denylist missed.
    if ((w[0] === 'git' || w[0] === 'rg') && (/[$\\`]/.test(seg) || !/^[\w\s.,:/@%+=-]*$/.test(seg.replace(/'[^']*'|"[^"]*"/g, '')))) return false;
    if (w[0] === 'git') return INERT_GIT.has(w[1]) && w.slice(2).every((t) => !t.startsWith('-') || GIT_FLAG.test(t));
    if (w[0] === 'rg' && w.some((t) => /^--(?:pre|hostname-bin)/.test(t))) return false;
    return INERT.has(w[0]);
  });
}

// `npx tsc` runs the repo's own node_modules/.bin/tsc and fetches nothing.
// Only a bare name with no flag before it (bar --no-install, which never
// fetches), in a command that doesn't cd elsewhere, found from cwd up to the
// repo root.
function localBin(name, cwd, root) {
  if (!cwd || !/^[a-z0-9][\w.-]*$/i.test(name)) return false;
  const real = (p) => { try { return realpathSync(p); } catch { return p; } };
  const top = root ? real(root) : null;
  // npm exec looks in one place: node_modules/.bin under the nearest
  // directory with a package.json or node_modules (its local prefix). The
  // search stays inside the repo, compared by path segment (a sibling
  // /repo-evil is not inside /repo).
  for (let d = real(cwd); ; d = dirname(d)) {
    if (top && d !== top && !d.startsWith(top + sep)) return false;
    if (existsSync(join(d, 'package.json')) || existsSync(join(d, 'node_modules'))) {
      try { const st = lstatSync(join(d, 'node_modules', '.bin', name)); return st.isFile() || st.isSymbolicLink(); } catch { return false; }
    }
    if (d === top || dirname(d) === d) return false;
  }
}

// Where a leading `cd <literal>` lands, when jig trusts the bins there: a
// directory inside the repo, or inside a worktree the repo itself lists
// (`git worktree list`, read from the repo's side, so a stray .git file
// can't claim to be one). Returns the directory and the top its bin search
// stops at, or null. The literal has no quotes, $, ~ or glob, so what the
// shell will cd into is exactly this path.
function cdTarget(p, root) {
  let r, top;
  // accessSync X_OK: a directory the shell can't enter makes `cd X; rest`
  // run rest where it started.
  try { r = realpathSync(p); top = realpathSync(root); if (!statSync(r).isDirectory()) return null; accessSync(r, fsc.X_OK); } catch { return null; }
  if (r === top || r.startsWith(top + sep)) return { dir: r, top };
  const listed = (git(root, ['worktree', 'list', '--porcelain']) ?? '').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => {
    try { return realpathSync(l.slice(9)); } catch { return null; }
  });
  const wt = listed.find((w) => w && (r === w || r.startsWith(w + sep)));
  return wt ? { dir: r, top: wt } : null;
}
// `cd X; rest` runs rest where it started only if the cd fails, and
// cdTarget has checked that X can be entered.
// The path can't start with - or + (`cd -` is $OLDPWD, `cd -P` is $HOME,
// zsh's `cd +1` is the dir stack). ponytail: a CDPATH set in the owner's
// shell profile would send `cd web` elsewhere; read $CDPATH if that shows up.
const LEADING_CD = /^\s*cd\s+([\w./@][\w./@+-]*)\s*(?:&&|;)\s*([\s\S]*)$/;
// Assignments a local-bin command may start with (`TZ=UTC npx vitest`):
// named ones npm, pnpm and yarn don't read. An allowlist, since npm_config_*,
// HOME and PATH all move where a bin is found.
const SAFE_ENV = /^(?:TZ|CI|NODE_ENV|FORCE_COLOR|NO_COLOR|LANG|LC_ALL|DEBUG|(?:VITE|NEXT_PUBLIC)_\w+)=\S*$/;
// Read-only: a command that writes files can delete node_modules/.bin/x or
// create a package.json that moves npm's prefix after jig has looked, and
// npx then fetches x. So no python, sed (its w command), rm, mkdir, git.
// sort -o and uniq's second argument write a file, so neither is here.
const CHILD = new Set(['tr', 'cut', 'jq', 'diff', 'true', 'sleep']);
// An output redirect to a file, outside quotes: `>f`, `>>f`, `>|f`, `>&f`,
// `>& f`, `&>f`. `2>&1`, `>&2`, `2>&-` and `>/dev/null` write none.
const WRITES = (seg) => />{1,2}\|?\s*(?:&\s*)?(?!\d+(?:\s|$)|-(?:\s|$)|\/dev\/null\b)[^\s&]/.test(seg.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, '""'));
const PMS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const PM_OK = new Set(['exec', 'x', 'install', 'i', 'add', 'ci']);
const NO_FETCH = new Set(['--no-install', '--no']);

// Package names an install command would add. Lockfile installs (`npm ci`,
// bare `npm install`, `pip install -r req.txt`, `pip install -e .`) add none.
// Segments are split quote-aware, continuation lines are joined, and every
// heredoc body is read. Redirections (`2>&1`, `> out.log`) are skipped,
// and so is the value of a flag the matched tool really takes (npm `-w`,
// pnpm `--filter`): anything else is reported, so an unknown flag can't hide
// a package. Quoted text is still read, so `bash -c "npm i x"` asks.
// Every install that names a package asks (2.4.6): the declared-install skip
// of 2.4.3 to 2.4.5 was bypassed in every security review, so it's gone.
const TAKES_VALUE = {
  npm: ['-w', '--workspace', '--prefix', '--registry', '--cache'],
  pnpm: ['-F', '--filter', '-C', '--dir', '--registry'],
  yarn: ['--cwd', '--registry'],
  bun: ['--cwd', '--registry'],
  pypi: ['-r', '--requirement', '-c', '--constraint', '-e', '--editable', '--prefix', '-i', '--index-url', '-t', '--target'],
  // --git is left out on purpose: its URL is the source, so it is reported.
  crates: ['--path', '--root', '--branch', '--tag', '--rev'],
  conda: ['-c', '--channel', '-n', '--name', '-p', '--prefix'],
  nuget: ['-v', '--version', '-s', '--source', '-f', '--framework'],
};
export function installedPackages(command, { cwd = null, root = null, depth = 0 } = {}) {
  // Each shell operator in a quoted payload recurses once; a command with
  // more than this many can't be judged, so it asks.
  // Work grows with the number of installer words, so past a bound the
  // command asks instead of being parsed (a hook that times out fails open).
  if (depth > 64 || command.length > 100_000 || (command.match(/\b(?:npm|pnpm|yarn|bun|bunx|npx|pnpx|uvx|pip[\d.]*|uv|pipx|poetry|cargo|go|gem|composer|brew|conda|mamba|micromamba|deno|dotnet)\b/g) ?? []).length > 64) return [{ eco: 'shell', name: '(a command too long to judge)' }];
  if (inertCommand(command)) return [];
  // `cd web && npx tsc`: judge the rest from inside web, when web is a plain
  // path inside the repo or one of its worktrees. The cd itself installs nothing.
  const cd = root && cwd ? command.match(LEADING_CD) : null;
  const to = cd && cdTarget(resolve(cwd, cd[1]), root);
  if (to) return installedPackages(cd[2], { cwd: to.dir, root: to.top, depth: depth + 1 });
  // The local-bin skip holds only when nothing else in the command can move
  // the shell or the bin: every segment is a read-only command (INERT, CHILD:
  // a child process can't cd the shell, and none runs its arguments, so no
  // xargs, env, find or shell), a runner, or an install; no segment writes a
  // file through a redirect; no command substitution. Heredoc bodies are
  // input to a command, not shell, so they aren't segments here; the scan
  // below still reads them.
  // npm, pnpm, yarn and bun count only as a runner or an install: `npm run`,
  // `npm init`, `npm rm` and `node` run code or write files that can delete
  // the bin or move npm's prefix after jig has looked.
  // ponytail: another runner or an install in the same command
  // (`npx rimraf …`, `npm ci`, lifecycle scripts) runs repo code that could
  // still delete the bin; owner accepted that ceiling 2026-12-03 (auto mode
  // still has the classifier). Allow only READ_OK if it is ever exploited.
  const READ_OK = new Set([...INERT, ...CHILD]);
  const moves = /\$\(|`|<\(|>\(/.test(command) || shellSegments(command, { bodies: false }).some((seg) => {
    const w = seg.split(/\s+/);
    let i = 0;
    while (SAFE_ENV.test(w[i])) i++;
    // `timeout 300 npx tsc`; timeout runs its arguments, so the word after
    // the duration is the command (`timeout 9 rm -rf node_modules` is rm).
    if (w[i] === 'timeout') i += 2;
    const first = w[i];
    const ok = READ_OK.has(first) || ['npx', 'bunx'].includes(first) || (PMS.has(first) && PM_OK.has(w[i + 1]));
    // rg --pre runs a command on each file it searches.
    return !ok || WRITES(seg) || /\s-C\b|--prefix|\bcd\b|\bpushd\b|\s--pre\b/.test(seg);
  });
  const found = [];
  // Each line is judged on its own, including the lines of a quoted
  // multi-line payload (`bash -c 'echo hi<newline>npm i x'`) and every
  // heredoc body. 2.6.0 to 2.6.3 skipped bodies that cat, tee or a commit
  // message read, and each security review found a new spelling past that
  // skip, so 2.7.0 removed it: a commit message that names an install asks.
  for (const seg of shellSegments(command)) {
    for (const line of seg.replace(/\\\n/g, ' ').split('\n')) {
      for (const { re, eco, first, tool } of INSTALLERS) {
        let m = line.match(re);
        // Each npm/pnpm/yarn/bun in the line is judged on its own, so
        // `bash -c "npm test && npm i x"` can't hide the second behind the first.
        if (tool) {
          m = null;
          for (const at of line.matchAll(/\b(?:npm|pnpm|yarn|bun)\b/g)) {
            const here = line.slice(at.index).match(re);
            if (here && here.index === 0 && toolMatches(tool, at[0], line.slice(at.index + at[0].length).trim().split(/\s+/))) { m = here; break; }
          }
        }
        if (!m) continue;
        const rest = m[m.length - 1] ?? '';
        const runner = first && eco === 'npm' ? m[1] ?? 'npm' : null;
        const takes = TAKES_VALUE[eco === 'npm' && m[1] ? m[1] : eco] ?? [];
        const toks = rest.trim().split(/\s+/).filter(Boolean);
        let flagged = false;
        // Flags between the tool and its verb count too: npm honours
        // `npm --registry=X i y`. `python -m pip`'s -m is the launcher's.
        const head = m[0].slice(0, m[0].length - rest.length).trim().split(/\s+/);
        const flags = head.filter((t, k) => t.startsWith('-') && !(t === '-m' && /^python/.test(head[k - 1] ?? '')));
        for (let i = 0; i < toks.length; i++) {
          const t = toks[i];
          // Only npm documents --no / --no-install as "never fetch".
          if (runner && ['npx', 'npm'].includes(runner) && NO_FETCH.has(t) && !toks.slice(i + 1).some((x) => x === '--yes' || x === '-y')) break;
          if (takes.includes(t)) { flags.push(t); i++; flagged = true; continue; }
          if (/^\d*[<>]/.test(t)) { if (/^\d*[<>]{1,2}&?$/.test(t)) i++; continue; }
          // A git source given as --git=URL is what gets installed.
        if (eco === 'crates' && /^--git=/.test(t)) { found.push({ eco, name: t.slice(6), flags: ['--git'] }); continue; }
        // npx --package=<pkg> <bin> fetches <pkg>, whatever the bin is called.
        if (runner && /^--package=./.test(t)) { found.push({ eco, name: t.slice(10), run: 'run', flags }); flags.push(t); flagged = true; continue; }
        if (t.startsWith('-')) { flags.push(t); flagged = true; continue; }
          // A shell operator inside a quoted payload ends this command; the rest
          // is judged as a command line of its own.
          if ([';', '&&', '||', '|', '&'].includes(t)) { found.push(...installedPackages(toks.slice(i + 1).join(' '), { cwd, root, depth: depth + 1 })); break; }
          if (t.startsWith('$(')) continue; // the substitution's own words follow
          if (t === '.' || t.startsWith('./') || t.startsWith('/')) continue;
          // A name in a variable can't be checked, so it asks as written.
          const name = t.replace(/^['"(`]+|['")`;]+$/g, '');
          if (!name) continue;
          if (runner && ['npx', 'bunx'].includes(runner) && !flagged && !moves && localBin(name, cwd, root)) break;
          found.push({ eco, name, flags, ...(first ? { run: tool === CREATE_VERBS ? 'create' : 'run' } : {}) });
          // `a;` ends the command too: judge what follows on its own.
          if (/(?:;|&&|\|\|)['"]?$/.test(t)) { found.push(...installedPackages(toks.slice(i + 1).join(' '), { cwd, root, depth: depth + 1 })); break; }
          if (first) break;
        }
      }
  }
  }
  const seen = new Set();
  return found.filter((p) => { const k = `${p.eco}\0${p.name}\0${p.run ?? 'add'}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

// A command split at unquoted ;, &&, ||, | and newlines. A heredoc body
// stays with the segment that opened it, so its lines aren't commands.

export function shellSegments(cmd, { bodies = true } = {}) {
  const out = [];
  let cur = ''; let q = null; let hd = -1;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    // Where an unquoted `<<` starts: a quoted "<<EOF" opens no heredoc.
    if (!q && c === '<' && cmd[i + 1] === '<' && hd === -1 && !/[\w)$]$/.test(cur)) hd = cur.length;
    if (q) { cur += c; if (c === '\\' && q === '"' && i + 1 < cmd.length) cur += cmd[++i]; else if (c === q) q = null; continue; }
    if (c === "'" || c === '"') { q = c; cur += c; continue; }
    if (c === '\\' && i + 1 < cmd.length) { cur += c + cmd[++i]; continue; }
    const two = cmd.slice(i, i + 2);
    if (c === '\n') {
      const h = hd === -1 ? null : cur.slice(hd).match(/^<<-?\s*(['"]?)([\w.-]+)\1/);
      if (h) {
        const rest = cmd.slice(i + 1);
        const end = rest.search(new RegExp(`^\\s*${h[2].replace(/[.-]/g, '\\$&')}\\s*$`, 'm'));
        const body = end === -1 ? rest : rest.slice(0, end);
        if (bodies) cur += `\n${body}`;
        i += body.length + (end === -1 ? 0 : (rest.slice(end).match(/^.*$/m)?.[0].length ?? 0));
      }
      out.push(cur); cur = ''; hd = -1; continue;
    }
    // A lone `&` (background) and `|&` end a segment too; `2>&1`, `&>` and
    // `>&` are redirections.
    const amp = c === '&' && two !== '&&' && two !== '&>' && cmd[i - 1] !== '>' && cmd[i - 1] !== '&';
    if (c === ';' || two === '&&' || two === '||' || two === '|&' || c === '|' || amp) { if (two === '&&' || two === '||' || two === '|&') i++; out.push(cur); cur = ''; hd = -1; continue; }
    cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

// A real `git commit` segment: allowing a subshell, sudo/env/command/time/
// nice/exec, env assignments, a path to git, and git's own options before the
// subcommand; `sh -c "..."` is looked into. A dry run isn't a commit.
// Misses: aliases, functions, scripts and `eval`.
const PREFIX = String.raw`(?:[({]\s*)*(?:(?:sudo|env|command|time|nice|exec)\s+(?:-\S+\s+)*|\w+=\S*\s+)*`;
const GITOPT = String.raw`(?:-[cC]\s+(?:"[^"]*"|'[^']*'|\S+)|--(?:git-dir|work-tree|namespace)(?:=\S+|\s+\S+)|--[\w-]+(?:=\S+)?)`;
const COMMIT = new RegExp(String.raw`^${PREFIX}(?:\S*/)?\\?git(?:\s+${GITOPT})*\s+commit(?=\s|$|[)}])`);
export function commitSegment(cmd) {
  for (const seg of shellSegments(cmd)) {
    const inner = seg.match(/^(?:\S*\/)?(?:ba|z|da)?sh\s+-c\s+(['"])([\s\S]*)\1\s*$/);
    if (inner) { const s = commitSegment(inner[2]); if (s) return s; continue; }
    if (COMMIT.test(seg) && !/\s--dry-run\b/.test(seg)) return seg;
  }
  return null;
}
export const isGitCommit = (cmd) => commitSegment(cmd) !== null;
const VERIFIED_NONE = /Verified: none \([^)\s][^)]*\)/;

// What the commit's own message says, read from its segment (-m, a heredoc)
// or a -F file. null when there's no message flag (an editor will open, or
// --no-edit reuses a message jig can't see).
function commitMessage(seg, cwd) {
  if (VERIFIED_NONE.test(seg)) return { none: true };
  const f = seg.match(/(?:^|\s)(?:-[a-zA-Z]*F\s*|--file(?:=|\s+))(?:"([^"]+)"|'([^']+)'|([^\s'"]+))/);
  const file = f ? (f[1] ?? f[2] ?? f[3]) : null;
  if (file && file !== '-') {
    const p = isAbsolute(file) ? file : join(cwd, file);
    try {
      const st = lstatSync(p);
      if (st.isFile() && st.size <= 65536) return { none: VERIFIED_NONE.test(readFileSync(p, 'utf8')) };
    } catch { /* unreadable: judged as a message without the line */ }
    return { none: false };
  }
  if (file || /(?:^|\s)(?:-[a-zA-Z]*m|--message)(?=[\s=]|$|["'])/.test(seg)) return { none: false };
  return null;
}

// The commit gate, observed by default (JIG_GATES=enforce:commit to ask).
// It only looks at repos where jig is in use: an active plan with
// checks.json, or a review record. It compares the working-tree fingerprint,
// not the index, so a commit that leaves verified changes unstaged can pass.
function commitGate(input, root, seg) {
  const plans = activePlans(root);
  const reviewRecs = readJsonl(root, 'reviews.jsonl');
  const used = plans.some(({ path, plan }) => planChecks(path, plan).exists) || reviewRecs.length > 0;
  // A Blocked slice may commit its work in progress, but only when every
  // plan being built is blocked: one blocked plan doesn't excuse another.
  const building = plans.filter(({ path, plan }) => doingSlice(plan) && planChecks(path, plan).exists);
  if (!used || (building.length && building.every(({ plan }) => blockedReason(plan)))) return null;
  const msg = commitMessage(seg, input.cwd ?? root);
  if (msg?.none) return null;
  const tree = workTree(root);
  if (!tree) return null;
  const passed = (r) => (r.results ?? []).length > 0 && r.results.every((x) => x.pass);
  // Only a passing record is cover: a fix-first review at this tree is not.
  if (evidence(root).some((r) => r.tree === tree && passed(r)) || reviewRecs.some((r) => !r.kind && r.tree === tree && r.verdict === 'ready')) return null;
  const why = `jig: this commit's tree (${tree.slice(0, 7)}) has no current passing evidence or review record`;
  const fix = 'Run `jig verify --record` or jig:review first, or say in the message why nothing was verified.';
  // No message flag: the message can't be read, so this is only logged.
  if (!msg) { observe(input, 'pre-bash', 'commit', ask('commit', `${why}, and it has no message flag (message unknown: an editor will open or a message is reused). Logged only.`)); return null; }
  // A gate that keeps firing gets switched off: when it enforces, two per
  // session, then it lets go. Observed, every fire is logged, so the count
  // the owner decides from is complete.
  if (!observed('commit')) {
    const st = sessionState(root, input);
    const fired = st.data.commitFired ?? 0;
    if (fired >= 2) return null;
    st.data.commitFired = fired + 1;
    st.save();
  }
  return ask('commit', `${why}, and its message has no "Verified: none (<reason>)" line. ${fix}`);
}

export function preBash(input) {
  const cmd = input.tool_input?.command ?? '';
  const root = rootOf(input);
  if (activePlans(root).length) keepStartTree(root, sessionState(root, input));
  // Fail closed: if the parser throws, the command still asks.
  let pkgs;
  try { pkgs = installedPackages(cmd, { cwd: input.cwd ?? root, root }); } catch (e) { pkgs = [{ eco: 'shell', name: `(jig could not parse this command: ${e.message})` }]; }
  if (!pkgs.length) {
    const seg = commitSegment(cmd);
    return seg ? commitGate(input, root, seg) : null;
  }
  const reason = installReason(pkgs, activePlans(root).length > 0);
  if (!isAway(input)) return ask('install', reason);
  // Nobody to ask. In auto mode the classifier decides an install the owner
  // already decided; the S1 spike showed it lets a made-up name through, so
  // nothing else gets that far. Other away modes have no classifier.
  const decided = decidedPackages(root, input);
  const unnamed = pkgs.filter((p) => !isDecided(p, decided));
  const source = sourceChanged(cmd, pkgs);
  if (input.permission_mode === 'auto' && decided.length && !unnamed.length && !source) {
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: `jig: ${pkgs.map(shown).join(', ')} ${pkgs.length > 1 ? 'are' : 'is'} named in the approved plan's Decisions, so jig leaves this to the auto-mode classifier. jig checked the name, not where it is fetched from.` } };
  }
  const why = input.permission_mode !== 'auto' ? `There is no auto-mode classifier in this mode, so jig denies every install that names a package.`
    : source && !unnamed.length ? `The command changes where the package comes from (a registry, index, config or --package flag, or a registry env var), which no entry in the plan's Decisions covers.`
    : `Unattended, jig lets an install through only when an approved plan's Decisions list it in the Packages field of a decision with "Decided:" (Packages: \`left-pad\`, \`pypi:requests==2.32.3\`), committed before the session started. Not named: ${unnamed.map(shown).join(', ')}.`;
  return ask('install', `${reason} ${why}`);
}

// Where the package comes from, judged from the install's own flags (each
// package carries those of the command that names it). An allowlist per
// ecosystem: pip and npm take abbreviated (--ind) and attached (-ihttps://)
// flags, so a list of source flags was bypassed. Any other flag, or any flag
// in an ecosystem with no list, counts as a source change.
const SAFE_FLAGS = {
  npm: new Set(['-D', '--save-dev', '-E', '--save-exact', '-P', '--save-prod', '-O', '--save-optional', '-S', '--save', '--no-save', '-g', '--global',
    '--no-audit', '--no-fund', '--ignore-scripts', '--legacy-peer-deps', '-y', '--yes', '-w', '--workspace', '-F', '--filter', '-W', '--dev', '--exact']),
  pypi: new Set(['-U', '--upgrade', '--user', '-q', '--quiet', '--no-deps', '--dev', '--pre', '--no-cache-dir', '--break-system-packages']),
  crates: new Set(['--dev', '--build', '--locked', '-F', '--features', '--force', '-f']),
};
// Env assignments that can move a registry: any key under an installer's
// prefix, HOME (where user config lives) and Go's proxy settings, unless the
// key is on SAFE_KEY. An allowlist: the keys that redirect are too many to list.
const ENV_ASSIGN = /(?:^|[\s;&|(])(?:export\s+)?([A-Za-z_]\w*)=/g;
// npm reads its keys in any case; Go, Cargo, Bundler, RubyGems and Composer
// use upper case. Go's are its documented fetch settings, so GOOGLE_* isn't one.
const registryKey = (k) => /^(?:npm_config_|pip_|uv_|yarn_|pnpm_|bun_|corepack_)/i.test(k) || /^(?:GO(?:PROXY|FLAGS|SUMDB|NOSUMDB|NOSUMCHECK|PRIVATE|NOPROXY|INSECURE|PATH|MODCACHE|ENV|VCS|AUTH|TOOLCHAIN)$|CARGO_|BUNDLE_|GEM_|COMPOSER_)/.test(k) || ['HOME', 'XDG_CONFIG_HOME'].includes(k);
const SAFE_KEY = /^(?:npm_config_(?:loglevel|fund|audit|progress|update_notifier|yes)|pip_(?:disable_pip_version_check|quiet|progress_bar|no_input|root_user_action)|uv_(?:link_mode|quiet|no_progress|frozen|locked|python)|yarn_enable_progress_bars)$/i;
const sourceChanged = (cmd, pkgs) => [...cmd.matchAll(ENV_ASSIGN)].some((m) => registryKey(m[1]) && !SAFE_KEY.test(m[1]))
  || pkgs.some((p) => (p.flags ?? []).some((f) => !SAFE_FLAGS[p.eco]?.has(f)));
// ponytail: registry config (.npmrc, pip.conf, `npm config set`) isn't
// read; a config check was bypassed or false-denied in both S3 review rounds.
// Decision 2 lets a bypass fall to the classifier, and under jig run S6's
// network allowlist stops any registry but the default.
// A plain registry name with an optional simple version: no alias, URL or path.
const DECIDED_ECO = /^(?:(npm|pypi|crates|rubygems|go|brew|conda|nuget|deno|packagist):)?(.*)$/;
// A plain registry name (npm scopes, go and packagist paths have a /) and an
// optional simple version after @ or ==. No alias (`x@npm:y`), URL, path or
// range: those aren't a name the owner listed, so they're never decided.
function splitSpec(spec) {
  const m = spec.match(/^(.+?)(?:(?:@|==)([\w.+-]+))?$/);
  return m && /^@?[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/.test(m[1]) ? { name: m[1], version: m[2] ?? null } : null;
}

// Backticked names in the Decisions of each plan that was approved or
// building at the commit this session started from. The working copy and
// later commits don't count: the agent can write those.
function decidedPackages(root, input) {
  if (!repoRoot(root)) return [];
  const start = sessionState(root, input).data.startHead;
  if (!start) return [];
  const out = [];
  for (const { path } of activePlans(root)) {
    const text = git(root, ['show', `${start}:${relative(root, path)}`]);
    if (!text) continue;
    const plan = parsePlan(text);
    if (!['approved', 'building'].includes(plan.header?.status?.toLowerCase())) continue;
    for (const l of section(plan, 'Decisions')?.body ?? []) {
      if (!/Decided:\s*\S/.test(l)) continue;
      // Only the names the owner listed on purpose: `Packages: `left-pad`,
      // `pypi:requests==2.32.3``. Reading names out of the prose let rejected
      // and negated ones through in two review rounds.
      const m = l.match(/\bPackages:\s*((?:`[^`]+`[\s,]*(?:and\s+)?)+)/);
      for (const t of m?.[1].matchAll(/`([^`]+)`/g) ?? []) {
        const [, eco = 'npm', spec] = t[1].match(DECIDED_ECO);
        const d = splitSpec(spec);
        if (d) out.push({ eco, ...d });
      }
    }
  }
  return out;
}
// A decision without a version covers any simple version; one with a
// version covers exactly that one.
function isDecided(p, decided) {
  // What is fetched: `npm init x` fetches create-x.
  const m = splitSpec(shown(p));
  // PyPI names compare as PEP 503 does: case, -, _ and . are the same.
  const norm = (n) => (p.eco === 'pypi' ? n.toLowerCase().replace(/[-_.]+/g, '-') : n);
  return Boolean(m) && decided.some((d) => d.eco === p.eco && norm(d.name) === norm(m.name) && (d.version === null || d.version === m.version));
}

// A runner (npx, dlx, uvx, create) fetches code and runs it without adding
// it to the repo, so it isn't a dependency decision; say what it is instead.
// It still asks: an unpinned fetch runs whatever is published right now.
// Pinned only from an allowlist: the whole token is a plain registry name
// with an exact x.y.z version, and every flag before it is one that can't
// change what is fetched (-y, -q). Any other flag (-p, --from, --registry), a
// URL, git or path spec, a range or a tag: not shown as pinned.
const PINNED = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(?:@|==)\d+\.\d+\.\d+(?:-[\w.]+)?$/i;
const SAFE_RUN_FLAGS = new Set(['-y', '--yes', '-q', '--quiet']);
const pinned = (p) => PINNED.test(p.name) && (p.flags ?? []).every((f) => SAFE_RUN_FLAGS.has(f));
// A bare npm name (optional scope, optional version): what create/init runs.
const NPM_NAME = /^(?:(@[a-z0-9][\w.-]*)(?:\/([a-z0-9][\w.-]*))?|([a-z0-9][\w.-]*))(@[\w.^~<>=-]+)?$/i;
function shown(p) {
  if (p.run !== 'create') return p.name;
  // `npm init vite` runs create-vite; `@scope/x` runs @scope/create-x.
  // Anything else (a URL, git or path source) is shown as written.
  const m = p.name.match(NPM_NAME);
  if (!m) return `${p.name} (not a registry name)`;
  const [, scope, sub, bare, ver = ''] = m;
  return scope ? `${scope}/create${sub ? `-${sub}` : ''}${ver}` : `create-${bare}${ver}`;
}
export function installReason(pkgs, planActive) {
  const label = (p) => `${shown(p)} (${p.eco})`;
  const adds = pkgs.filter((p) => !p.run);
  const runs = pkgs.filter((p) => p.run);
  const check = 'check that the name is the real package (hallucinated names get registered by attackers), its age and downloads';
  const out = [];
  if (adds.length) out.push(`this adds ${adds.map(label).join(', ')}. A new dependency is a one-way door: ${check}${planActive ? ", and record it in the plan's Decisions" : ''}.`);
  if (runs.length) {
    const loose = runs.filter((p) => !pinned(p));
    const pin = loose.length ? `${loose.map(shown).join(', ')} ${loose.length > 1 ? 'have' : 'has'} no exact version jig can confirm, so it can run whatever is published now` : 'It names an exact version';
    out.push(`this fetches and runs ${runs.map(label).join(', ')} without adding it to the repo. ${pin}. Before approving, ${check}.`);
  }
  return `jig: ${out.join(' Also, ')}`;
}

// The reason when a plan's last Log entry is `Blocked: <reason>`: the
// builder stopped on purpose (a spec conflict, a check that can't pass here,
// a missing service) and the owner decides. A later verify line, or any other
// entry after it, ends the block.
export function blockedReason(plan) {
  const last = logEntries(plan).pop() ?? '';
  return last.match(/^-\s*\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2})?:\s*Blocked:\s*(\S.*)$/)?.[1] ?? null;
}

export function stop(input) {
  if (input.stop_hook_active) return null;
  if ((input.background_tasks ?? []).length) return null;
  const root = rootOf(input);
  const st = sessionState(root, input);
  const doing = activePlans(root).filter(({ plan }) => doingSlice(plan));
  // Blocked plans are an accepted end state: no tree or rounds checks. The
  // owner hears about each once per session.
  const blocked = doing.map(({ path, plan }) => ({ rel: relative(root, path), why: blockedReason(plan) })).filter((b) => b.why);
  const told = new Set(st.data.blockedTold ?? []);
  const news = blocked.filter((b) => !told.has(`${b.rel}\0${b.why}`));
  const out = stopChecks(root, st, doing.filter(({ path }) => !blocked.some((b) => b.rel === relative(root, path))));
  if (!news.length) return out;
  st.data.blockedTold = [...told, ...news.map((b) => `${b.rel}\0${b.why}`)].slice(-20);
  st.save();
  const systemMessage = news.map((b) => `jig: ${b.rel} is blocked: ${b.why}. The agent stopped on purpose; this needs your decision.`).join(' ');
  return out ? { ...out, systemMessage } : { systemMessage };
}

function stopChecks(root, st, plans) {
  if (!plans.length) return null;
  // checks.json, or a brief plan's backticked Checks commands.
  // A brief slice with no backticked commands isn't held to anything (no
  // verify could clear it).
  const withChecks = plans.map(({ path, plan }) => ({ path, slice: doingSlice(plan), checks: planChecks(path, plan) })).filter((x) => x.checks.exists && Array.isArray(x.checks.data?.checks) && (!x.checks.brief || x.checks.data.checks.some((c) => c.slice === x.slice.id)));
  if (!withChecks.length) return null;
  const sliceChecks = withChecks.flatMap((x) => x.checks.data.checks.filter((c) => c.slice === x.slice.id));
  const cmd = sliceChecks.some((c) => c.fast === true) ? 'jig verify --fast --record' : 'jig verify --record';
  // In git, compare working trees, which also sees changes made through Bash.
  // Outside git, or if git fails, fall back to the Edit hook's timestamp.
  const tree = workTree(root);
  // An Edit-hook call counts as a change too, as it did before tree ids.
  const changed = Boolean(st.data.editedAt) || Boolean(tree && st.data.startTree && tree !== st.data.startTree);
  if (!changed) return null;
  // This plan's records only: another plan's failures aren't this slice's rounds.
  const rels = new Set(withChecks.map((x) => relative(root, x.path)));
  // ponytail: parses all of evidence.jsonl (about 6 KB a record for a 36-check plan); trim old records or keep a running count if Stop gets slow.
  const mine = evidence(root).filter((r) => rels.has(r.plan));
  const ev = mine[mine.length - 1] ?? null;
  const files = uncommitted(root);
  const run = `${files ? `Uncommitted now: ${files}. ` : ''}Run \`${cmd}\` for the slice in progress and report its result before finishing. If a check cannot run here, say which one and why.`;
  // Evidence that ran no checks proves nothing.
  if (!ev || !(ev.results ?? []).length) return block('tree', `jig: files changed and no \`jig verify\` has run a check. ${run}`);
  if (tree && !ev.tree) return block('tree', `jig: the last \`jig verify\` has no tree id (it was recorded before jig 2.1), so it can't show which files it checked. ${run}`);
  if (tree ? ev.tree !== tree : ev.t < st.data.editedAt) {
    return block('tree', `jig: files changed since the last \`jig verify\` that ran a check. ${run}`);
  }
  // Rounds per plan, from each plan's own last record when it covers this
  // tree. Each failing record blocks once; the next block needs a new verify.
  const blocked = new Set(st.data.blockedRecords ?? []);
  const reasons = [];
  for (const rel of rels) {
    const recs = mine.filter((r) => r.plan === rel);
    const last = recs[recs.length - 1];
    if (!last || blocked.has(last.t) || (tree ? last.tree !== tree : last.t < st.data.editedAt)) continue;
    const failing = (last.results ?? []).filter((r) => !r.pass);
    if (!failing.length) continue;
    blocked.add(last.t);
    reasons.push(roundsReason(rel, failing.map((f) => ({ id: f.id, why: f.why, n: failedRounds(recs, f.id) }))));
  }
  if (!reasons.length) return null;
  st.data.blockedRecords = [...blocked].slice(-50);
  st.save();
  return block('rounds', reasons.join(' '));
}

// Up to five paths that differ from the index, so a block says what it is
// about. Hashed here, as treeId does, because git status can run a repo's
// clean filters. The fingerprint can't be diffed, so this is "uncommitted
// now", not "changed since the verify".
function uncommitted(root) {
  const staged = git(root, ['ls-files', '-z', '-s']);
  const others = git(root, ['ls-files', '-z', '--others', '--exclude-standard']);
  if (staged === null || others === null) return '';
  const paths = others.split('\0').filter(Boolean);
  for (const e of staged.split('\0').filter(Boolean)) {
    const m = e.match(/^(\d+) ([0-9a-f]+) \d\t(.*)$/s);
    if (!m || m[1] === '160000') continue;
    let bytes;
    try { const st = lstatSync(join(root, m[3])); bytes = st.isSymbolicLink() ? Buffer.from(readlinkSync(join(root, m[3]))) : readFileSync(join(root, m[3])); } catch { paths.push(m[3]); continue; }
    const sha = createHash(m[2].length === 64 ? 'sha256' : 'sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    if (sha !== m[2]) paths.push(m[3]);
  }
  // Staged changes too: the index against HEAD (diff-index --cached reads no
  // working-tree file, so runs no filter).
  const cached = git(root, ['diff-index', '--cached', '--name-only', '-z', 'HEAD']);
  for (const p of (cached ?? '').split('\0').filter(Boolean)) if (!paths.includes(p)) paths.push(p);
  const shown = paths.filter((p) => !p.endsWith('/PLAN.md'));
  return shown.length ? shown.slice(0, 5).join(', ') + (shown.length > 5 ? ` and ${shown.length - 5} more` : '') : '';
}

function roundsReason(plan, rounds) {
  const out = rounds.filter((r) => r.n >= ROUNDS);
  const still = rounds.filter((r) => r.n < ROUNDS);
  const list = still.map((r) => `${r.id} (round ${r.n} of ${ROUNDS})`).join(', ');
  if (out.length) {
    return `jig (${plan}): ${out.map((r) => `${r.id} has failed ${r.n} verify rounds in a row`).join('; ')}. Stop, and don't try again unless the owner has told you to continue. Report to the owner what you changed in each round and the current error (${out.map((r) => `${r.id}: ${r.why || 'see jig verify'}`).join('; ')}), and let them decide.${list ? ` Also failing: ${list}.` : ''}`;
  }
  return `jig (${plan}): the last \`jig verify\` had failing checks (${still.map((r) => r.id).join(', ')}). Rounds so far: ${list}. Fix the code, not the check, and verify again, or tell the user plainly they are failing; don't describe the slice as done.`;
}

// After three failed rounds on one check, a person decides (the Claude Code
// team's rule; /ship stops after three pushes per issue).
const ROUNDS = 3;

// Consecutive failing records for one check, counted back to its last pass.
export function failedRounds(records, id) {
  let n = 0;
  for (let i = records.length - 1; i >= 0; i--) {
    const r = (records[i].results ?? []).find((x) => x.id === id);
    if (!r) continue;
    if (r.pass) break;
    n++;
  }
  return n;
}

const HANDLERS = { 'session-start': sessionStart, 'pre-edit': preEdit, 'pre-bash': preBash, stop };

// Modes where a prompt waits for a person who isn't there: an ask in auto
// mode skips the classifier and has no timeout, and in -p it's a denial
// nobody sees. JIG_AWAY=1 says the same for any mode.
const AWAY_MODES = ['auto', 'dontAsk', 'bypassPermissions'];
export const isAway = (input) => process.env.JIG_AWAY === '1' || AWAY_MODES.includes(input.permission_mode);

// Codex's circuit breaker: after this many denials a deny says stop.
const ROW = 3;
const SESSION = 10;

// An ask, turned into what an unattended session can act on. A CI workflow
// edit (gate rules) becomes a note: the agent records it and the owner reads
// it before the branch is pushed. Every other ask guards the evidence, so it
// becomes a deny that says to defer the question and carry on. Each deny
// counts towards the breaker; any other call ends a run of denials.
function unattended(input, out, gate) {
  const hs = out?.hookSpecificOutput;
  // State only in a repo: outside one, stateDir would create .jig-state in cwd.
  const root = repoRoot(input.cwd ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
  if (hs?.permissionDecision !== 'ask') {
    if (root) {
      const st = sessionState(root, input);
      if (st.data.denials?.row) { st.data.denials.row = 0; st.save(); }
    }
    return out;
  }
  const mode = input.permission_mode && process.env.JIG_AWAY !== '1' ? `permission mode ${input.permission_mode}` : 'JIG_AWAY=1';
  const ctx = hs.additionalContext ? { additionalContext: hs.additionalContext } : {};
  if (gate === 'rules') {
    const note = `${hs.permissionDecisionReason} Nobody is here to read it now (${mode}), so jig doesn't ask: append "- ${today()}: Deferred: <what this change does and why>" to the active plan's Log (with no active plan, list it in your final message), so the owner reads it before this branch is pushed.`;
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: [note, hs.additionalContext].filter(Boolean).join(' ') } };
  }
  // ponytail: read-modify-write with no lock; parallel tool calls can undercount. The driver enforces the breaker under jig run.
  let d = { row: 1, total: 1 };
  if (root) {
    const st = sessionState(root, input);
    d = st.data.denials = { row: (st.data.denials?.row ?? 0) + 1, total: (st.data.denials?.total ?? 0) + 1 };
    st.save();
  }
  const next = d.row >= ROW || d.total >= SESSION
    ? `That is ${d.row >= ROW ? `${d.row} jig denials in a row` : `${d.total} jig denials this session`}. Stop working around it: append "- ${today()}: Blocked: <what keeps being denied, and why the work needs it>" to the active plan's Log (with no active plan, say so in your final message) and end the session.`
    : `Nobody is here to answer (${mode}), so jig denies this instead of asking. Don't reach the same result another way (Bash, a script, another path). Append "- ${today()}: Deferred: <the question>; proceeding on <the assumption you make>" to the active plan's Log (with no active plan, list it in your final message) and carry on with work that doesn't depend on the answer. If the answer decides a one-way door (schema, public API, auth, data deletion, a new dependency, production), append "- ${today()}: Blocked: <the question>" instead and stop.`;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `${hs.permissionDecisionReason} ${next}`, ...ctx } };
}

// JIG_GATES=observe logs every ask and block to .git/jig/observe.jsonl and
// prints nothing; observe:<gate>,<gate> does that for the named gates only.
// Use it to count false positives before a gate enforces. Gates: protects,
// freeze, install, tree, rounds, rules (asks for CI workflows, logs the
// other rule files), and commit (observed unless JIG_GATES=enforce:commit).
// Gates that ship observed until the owner decides from observe.jsonl.
// JIG_GATES=enforce:<gate>,... makes one ask.
const OBSERVED_BY_DEFAULT = ['commit'];
function observed(gate) {
  const v = (process.env.JIG_GATES ?? '').trim();
  if (v === 'observe') return true;
  const m = v.match(/^(observe|enforce):(.*)$/);
  const named = m ? m[2].split(',').map((s) => s.trim()).includes(gate) : false;
  if (m?.[1] === 'observe' && named) return true;
  return OBSERVED_BY_DEFAULT.includes(gate) && !(m?.[1] === 'enforce' && named);
}

function observe(input, hook, gate, out) {
  const root = rootOf(input);
  const file = input.tool_input?.file_path;
  const entry = {
    v: 1, t: Date.now(), hook, gate, session: sid(input),
    decision: out.decision ?? out.hookSpecificOutput?.permissionDecision,
    reason: out.reason ?? out.hookSpecificOutput?.permissionDecisionReason,
    ...(file ? { file: relative(root, isAbsolute(file) ? file : join(root, file)) } : {}),
    ...(input.tool_input?.command ? { command: String(input.tool_input.command).slice(0, 200) } : {}),
  };
  appendFileSync(join(stateDir(root), 'observe.jsonl'), JSON.stringify(entry) + '\n');
}

export function runHook(name) {
  const fn = HANDLERS[name];
  if (!fn) { console.error(`jig hook: unknown hook "${name}" (${Object.keys(HANDLERS).join(', ')})`); return 2; }
  if (off(name)) return 0;
  try {
    const input = readStdin();
    const out = fn(input);
    let shown = null;
    if (out) {
      const { gate, ...rest } = out;
      if (gate && observed(gate)) {
        observe(input, name, gate, rest);
        // A message for the owner is never observed away with the gate.
        if (rest.systemMessage) shown = { systemMessage: rest.systemMessage };
      } else shown = rest;
    }
    if ((name === 'pre-edit' || name === 'pre-bash') && isAway(input)) shown = unattended(input, shown, out?.gate);
    if (shown) emit(shown);
  } catch (e) {
    // Guardrails, not a security boundary (Bash can edit files without Edit):
    // an unexpected error must not block all work. The protected-file check
    // above fails closed on its own known failure mode (invalid checks.json).
    process.stderr.write(`jig hook ${name}: ${e.message}\n`);
  }
  return 0;
}
