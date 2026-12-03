#!/usr/bin/env node
// Where permission prompts come from, read from local Claude Code transcripts.
// A prompt is a tool result decided by a person (source user_temporary, or a
// user rejection). It is jig's when the same tool call has a PreToolUse
// hook_success record whose ask reason starts with "jig". Newer builds don't
// always write that record, so a prompt with no hook record and no rule
// reason is counted as unattributed rather than guessed.
// Usage: node evals/prompt-audit.mjs [--days 30] [--root <projects dir>]... [--json] [--now <ISO time>]
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';

const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(name); return i === -1 ? null : argv[i + 1]; };
const roots = argv.flatMap((a, i) => (a === '--root' ? [argv[i + 1]] : []));
if (!roots.length) roots.push(join(homedir(), '.claude', 'projects'));
const now = opt('--now') ? Date.parse(opt('--now')) : Date.now();
const since = now - Number(opt('--days') ?? 30) * 864e5;

// Every .jsonl below the roots: sessions, and subagent transcripts under
// <session>/subagents/. Paths with jig's own eval temp dirs are skipped.
function files(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) { if (!/jig-(eval|live)/.test(name)) out.push(...files(p)); } else if (name.endsWith('.jsonl') && st.mtimeMs >= since) out.push(p);
  }
  return out;
}

const gate = (r) => (/is protected by check/.test(r) ? 'protected-test' : /checks\.json/.test(r) ? 'checks-json' : /Status:|frozen/.test(r) ? 'plan-freeze'
  : /CI workflow|rule file|gates off/.test(r) ? 'rules' : /fetches and runs/.test(r) ? 'runner' : /this adds/.test(r) ? 'install' : /commit/.test(r) ? 'commit' : 'other');
const stopKind = (r) => (/failing checks|verify rounds/.test(r) ? 'rounds' : /changed since/.test(r) ? 'changed-since-verify' : /no `jig verify`/.test(r) ? 'no-verify' : 'other');
const isJig = (t) => typeof t === 'string' && /^\s*jig[: (]/.test(t);
const inc = (o, k, n = 1) => { o[k] = (o[k] ?? 0) + n; };

export function audit(paths) {
  const r = { sessions: 0, modes: {}, prompts: { total: 0, jig: 0, other: 0, unattributed: 0 }, jigAsks: {}, otherPrompts: {}, askUser: { n: 0 }, denied: {}, stops: {}, context: { sessionStart: { n: 0, chars: 0 }, asks: { n: 0, chars: 0 } } };
  const waits = { jig: [], other: [], askUser: [] };
  let jigOk = 0;
  const sessions = new Set();
  // A session can be copied into several project dirs (worktrees, config
  // dirs), so each tool call and each session id counts once.
  const seen = new Set();
  for (const p of paths) {
    const tools = new Map(); const asks = new Map(); const modes = {};
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      if (!line.startsWith('{"') || line.startsWith('{"type":"api-request')) continue;
      let e; try { e = JSON.parse(line); } catch { continue; }
      const ts = Date.parse(e.timestamp);
      if (!(ts >= since && ts <= now)) continue;
      if (e.type === 'assistant') {
        for (const c of e.message?.content ?? []) if (c.type === 'tool_use') tools.set(c.id, { name: c.name, ts });
      } else if (e.type === 'attachment') {
        const a = e.attachment ?? {};
        if (a.type === 'hook_success' && a.hookEvent === 'PreToolUse' && a.stdout?.includes('jig')) {
          let o; try { o = JSON.parse(a.stdout).hookSpecificOutput ?? {}; } catch { o = {}; }
          if (o.permissionDecision === 'ask' && isJig(o.permissionDecisionReason)) asks.set(a.toolUseID, o.permissionDecisionReason);
        } else if (a.type === 'hook_additional_context' && a.hookEvent === 'SessionStart') {
          for (const c of a.content ?? []) if (isJig(c)) { r.context.sessionStart.n++; r.context.sessionStart.chars += c.length; }
        } else if (a.type === 'hook_blocking_error' && a.hookEvent === 'Stop') {
          const b = a.blockingError?.blockingError ?? a.blockingError;
          if (isJig(typeof b === 'string' ? b : '')) inc(r.stops, stopKind(b));
        }
      } else if (e.type === 'user') {
        if (e.permissionMode && !e.toolUseResult) inc(modes, e.permissionMode);
        const pd = e.permissionDecision;
        const tr = Array.isArray(e.message?.content) ? e.message.content.find((c) => c.type === 'tool_result') : null;
        if (!pd || !tr || seen.has(tr.tool_use_id)) continue;
        seen.add(tr.tool_use_id);
        const tool = tools.get(tr.tool_use_id) ?? {};
        const byPerson = pd.source === 'user_temporary' || ['user-rejected', 'cancelled'].includes(e.toolDenialKind);
        const wait = tool.ts ? (ts - tool.ts) / 1000 : null;
        if (!byPerson) { if (pd.decision === 'reject') inc(r.denied, pd.reasonType ?? pd.source ?? 'unknown'); continue; }
        if (tool.name === 'AskUserQuestion') { r.askUser.n++; if (wait !== null) waits.askUser.push(wait); continue; }
        r.prompts.total++;
        const reason = asks.get(tr.tool_use_id);
        if (reason) {
          r.prompts.jig++; inc(r.jigAsks, gate(reason)); r.context.asks.n++; r.context.asks.chars += reason.length;
          if (pd.decision === 'accept') jigOk++;
          if (wait !== null) waits.jig.push(wait);
        } else {
          if (pd.reasonCode || pd.reasonType) { r.prompts.other++; inc(r.otherPrompts, pd.reasonCode ?? pd.reasonType); } else r.prompts.unattributed++;
          if (wait !== null) waits.other.push(wait);
        }
      }
    }
    // One session per transcript file that a person typed into; subagents add events only.
    const top = Object.entries(modes).sort((a, b) => b[1] - a[1])[0];
    const id = basename(p, '.jsonl');
    if (top && !sessions.has(id)) { sessions.add(id); inc(r.modes, top[0]); }
  }
  r.sessions = sessions.size;
  r.approval = { jig: `${jigOk}/${r.prompts.jig}` };
  const stat = (a) => { a.sort((x, y) => x - y); return { n: a.length, median: a.length ? Math.round(a[(a.length - 1) >> 1]) : null, over10m: a.filter((x) => x > 600).length, totalH: +(a.reduce((x, y) => x + y, 0) / 3600).toFixed(1) }; };
  r.waits = { jig: stat(waits.jig), other: stat(waits.other), askUser: stat(waits.askUser) };
  return r;
}

const r = audit(roots.filter(existsSync).flatMap(files));
if (argv.includes('--json')) console.log(JSON.stringify(r, null, 2));
else {
  const list = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ') || 'none';
  console.log(`${r.sessions} sessions (${list(r.modes)})`);
  console.log(`jig asks: ${r.prompts.jig} of ${r.prompts.total} prompts (${list(r.jigAsks)}); approved ${r.approval.jig}`);
  console.log(`other prompts: ${r.prompts.other} (${list(r.otherPrompts)}); unattributed: ${r.prompts.unattributed}; AskUserQuestion: ${r.askUser.n}`);
  console.log(`waits: jig median ${r.waits.jig.median ?? '-'} s, ${r.waits.jig.over10m} over 10 min, ${r.waits.jig.totalH} h total; other ${r.waits.other.totalH} h; AskUserQuestion ${r.waits.askUser.totalH} h`);
  console.log(`denied without a prompt: ${list(r.denied)}; Stop blocks: ${list(r.stops)}`);
}
