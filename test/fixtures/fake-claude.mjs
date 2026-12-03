#!/usr/bin/env node
// A stand-in for `claude -p` that jig run's tests put on PATH. Each call
// plays the next step of the JSON array in $FAKE_STEPS and appends its argv
// and the JIG_ env to $FAKE_STEPS.calls.jsonl. A step can:
//   files: { path: content }  write files (paths relative to the cwd)
//   done: 'S1'                mark that slice [done] in the plan
//   drop: 'S2'                mark that slice [dropped]
//   log: '...'                append a Log line to the plan
//   commit: false             skip the commit (default: commit when anything changed)
//   untracked: { path: c }    write files after the commit, left uncommitted
//   sh: 'cmd'                 run a shell command after the commit
//   tools: ['ok', 'deny']     tool calls in order; 'deny' ones are permission denials
//   cost: 0.5                 total_cost_usd
//   exit: 1                   exit code, with no result event when not 0
//   sleep: 5000               ms to wait before answering (for the timeout)
import { readFileSync, writeFileSync, appendFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const stepsPath = process.env.FAKE_STEPS;
const steps = JSON.parse(readFileSync(stepsPath, 'utf8'));
const countPath = `${stepsPath}.count`;
const n = existsSync(countPath) ? Number(readFileSync(countPath, 'utf8')) : 0;
writeFileSync(countPath, String(n + 1));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('JIG_')));
appendFileSync(`${stepsPath}.calls.jsonl`, JSON.stringify({ argv: process.argv.slice(2), env, pid: process.pid, settings: settingsOf(process.argv) }) + '\n');
const step = steps[n] ?? {};
function settingsOf(argv) { const i = argv.indexOf('--settings'); return i < 0 ? null : JSON.parse(readFileSync(argv[i + 1], 'utf8')); }

const cwd = process.cwd();
const plan = join(cwd, 'docs/plans', readdirSync(join(cwd, 'docs/plans'))[0], 'PLAN.md');
let changed = false;
for (const [p, c] of Object.entries(step.files ?? {})) { writeFileSync(join(cwd, p), c); changed = true; }
if (step.done || step.drop || step.log) {
  let t = readFileSync(plan, 'utf8');
  if (step.done) t = t.replace(new RegExp(`(### ${step.done}: .*)\\[(?:todo|doing)\\]`), '$1[done]');
  if (step.drop) t = t.replace(new RegExp(`(### ${step.drop}: .*)\\[(?:todo|doing)\\]`), '$1[dropped]');
  if (step.log) t = t.trimEnd() + `\n${step.log}\n`;
  writeFileSync(plan, t);
  changed = true;
}
if (changed && step.commit !== false) {
  execFileSync('git', ['add', '-A'], { cwd });
  execFileSync('git', ['commit', '-qm', `fake session ${n + 1}`], { cwd });
}
for (const [p, c] of Object.entries(step.untracked ?? {})) writeFileSync(join(cwd, p), c);
if (step.sh) execFileSync('sh', ['-c', step.sh], { cwd, stdio: 'ignore' });

const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
out({ type: 'system', subtype: 'init', session_id: `fake-${n + 1}`, tools: ['Bash', 'Edit'] });
const denials = [];
(step.tools ?? []).forEach((kind, i) => {
  const id = `tu_${n + 1}_${i}`;
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: `echo ${i}` } }] } });
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: kind === 'deny', content: kind === 'deny' ? 'jig: denied' : 'ok' }] } });
  if (kind === 'deny') denials.push({ tool_name: 'Bash', tool_use_id: id, tool_input: { command: `echo ${i}` } });
});

setTimeout(() => {
  if (step.exit) { process.stderr.write('fake claude failed\n'); process.exit(step.exit); }
  out({
    type: 'result', subtype: 'success', is_error: false, session_id: `fake-${n + 1}`, num_turns: (step.tools ?? []).length + 1,
    total_cost_usd: step.cost ?? 0.5, permission_denials: denials, result: 'done',
    usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 2000, cache_creation_input_tokens: 300 },
  });
}, step.sleep ?? 0);
