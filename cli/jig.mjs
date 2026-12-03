#!/usr/bin/env node
// jig: plan, verify and guard agent-built work. No dependencies; Node 20+.
import { relative, join, isAbsolute } from 'node:path';
import { statSync, readdirSync, existsSync, readFileSync } from 'node:fs';
import { lintFile } from './lib/lint.mjs';
import { newPlan } from './lib/scaffold.mjs';
import { statusSummary, draftSummary, findPlans, activePlans, doingSlice, plansDir } from './lib/status.mjs';
import { verifyPlan, changedNote, trailer } from './lib/verify.mjs';
import { repoRoot } from './lib/git.mjs';

const VERSION = '2.8.0';
const HELP = `jig ${VERSION}

Usage:
  jig new <slug> [--tier brief|full|program] [--title "..."] [--dir <plans dir>]
  jig lint [PLAN.md|dir ...] [--json] [--no-paths]
                                         Check plans against the format (default: every plan in docs/plans);
                                         --no-paths skips Touch path checks for plans linted outside their repo
  jig status                             Active plans, their Now line, the current slice, and drafts
  jig verify [--plan P] [--slice S1] [--fast] [--check C1,C2] [--record]
                                         Run checks from checks.json; --record appends the result to the Log
  jig doctor [--json] [--ack]            Report harness gaps in this repo (changes nothing in the repo);
                                         --ack records that you've read the repo's agent config
  jig review [--base <ref> | --pr <n>] [--json] [--blind] [--record <findings.json>] [--outcome <id> <outcome>] [--propose]
                                         The brief a review starts from: base, tree, triggers, REVIEW.md
                                         entries from the base, and the last evidence and review records
  jig run [PLAN.md] [--budget 10] [--max-slices 5] [--slice-budget <usd>] [--timeout <min>] [--model <m>] [--dry-run]
                                         Build an approved plan unattended: one headless claude session per
                                         slice on jig/<slug>, checked by jig after each; stops when it ships,
                                         blocks, stalls or hits a cap, reviews the branch when it ships,
                                         then writes .git/jig/runs/<time>.md.
                                         Spends money: --budget is the total cap in USD
  jig observe                            What observed gates would have asked or blocked (.git/jig/observe.jsonl)
  jig hook <session-start|pre-edit|pre-bash|stop>   Hook entry points (read JSON on stdin)

Exit codes: 0 ok, 1 problems found or checks failed, 2 usage error.`;

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      if (v !== undefined) flags[k] = v;
      else if (argv[i + 1] && !argv[i + 1].startsWith('--')) flags[k] = argv[++i];
      else flags[k] = true;
    } else pos.push(a);
  }
  return { pos, flags };
}

// A directory argument means every PLAN.md below it (bounded depth, no node_modules).
function expand(p, depth = 0) {
  if (!existsSync(p) || !statSync(p).isDirectory()) return [p];
  if (depth > 4) return [];
  return readdirSync(p).flatMap((n) => (n === 'node_modules' || n.startsWith('.') ? [] : n === 'PLAN.md' ? [join(p, n)] : statSync(join(p, n)).isDirectory() ? expand(join(p, n), depth + 1) : []));
}

const BOOL = new Set(['json', 'fast', 'record', 'help', 'no-paths', 'ack', 'blind', 'propose', 'dry-run']);
// The flags each command reads; anything else is a typo the user should hear about.
const FLAGS = {
  new: ['tier', 'title', 'dir'], lint: ['json', 'no-paths'], status: [], verify: ['plan', 'slice', 'fast', 'check', 'record'],
  doctor: ['json', 'ack'], run: ['plan', 'budget', 'max-slices', 'slice-budget', 'timeout', 'model', 'dry-run'], review: ['base', 'pr', 'json', 'blind', 'record', 'outcome', 'propose', 'file', 'note'], observe: [], hook: [],
};
const VALUED = { run: ['plan', 'budget', 'max-slices', 'slice-budget', 'timeout', 'model'], new: ['tier', 'title', 'dir'], verify: ['plan', 'slice', 'check'], review: ['base', 'pr', 'outcome', 'file', 'note'] };

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  // boolean flags must not swallow the next positional
  const { pos, flags } = parseArgs(rest.flatMap((a) => (BOOL.has(a.replace(/^--/, '')) && a.startsWith('--') ? [a + '=true'] : [a])));
  const cwd = process.cwd();
  const inGit = repoRoot(cwd);
  const root = inGit ?? cwd;
  if (FLAGS[cmd]) {
    const bad = Object.keys(flags).filter((k) => !FLAGS[cmd].includes(k));
    if (bad.length) { console.error(`jig ${cmd}: unknown flag --${bad[0]} (accepts: ${FLAGS[cmd].map((f) => `--${f}`).join(' ') || 'no flags'})`); return 2; }
    const empty = (VALUED[cmd] ?? []).find((k) => flags[k] === true || flags[k] === 'true' && !BOOL.has(k));
    if (empty && !(cmd === 'review' && empty === 'outcome')) { console.error(`jig ${cmd}: --${empty} needs a value`); return 2; }
    if (!inGit && ['review', 'observe', 'run'].includes(cmd)) { console.error(`jig ${cmd}: not a git repository (run it inside one)`); return 2; }
  }

  switch (cmd) {
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      console.log(HELP);
      return 0;
    case '--version':
    case '-v':
      console.log(VERSION);
      return 0;

    case 'new': {
      if (!pos[0]) { console.error('jig new: give a slug, e.g. jig new csv-export'); return 2; }
      try {
        const files = newPlan(root, pos[0], { tier: flags.tier ?? 'brief', title: flags.title, dir: flags.dir ?? plansDir(root) });
        for (const f of files) console.log(`wrote ${relative(cwd, f)}`);
        return 0;
      } catch (e) { console.error(`jig new: ${e.message}`); return 2; }
    }

    case 'lint': {
      const targets = pos.length ? pos.flatMap((p) => expand(isAbsolute(p) ? p : join(cwd, p))) : findPlans(root);
      if (!targets.length) { console.error(`jig lint: no plans found under ${plansDir(root)}/`); return 2; }
      const reports = targets.map((t) => lintFile(t, { cwd, paths: flags['no-paths'] !== 'true' }));
      if (flags.json === 'true' || flags.json === true) { console.log(JSON.stringify(reports, null, 2)); }
      else {
        for (const r of reports) {
          const rel = relative(cwd, isAbsolute(r.path) ? r.path : join(cwd, r.path));
          if (!r.problems.length) { console.log(`${rel}: ok`); continue; }
          for (const p of r.problems) console.log(`${rel}:${p.line}: ${p.level} ${p.rule} ${p.msg}`);
        }
      }
      return reports.some((r) => r.problems.some((p) => p.level === 'error')) ? 1 : 0;
    }

    case 'status': {
      const lines = statusSummary(root, { max: 10 });
      console.log(`Plans live in ${plansDir(root)}/ (set "plansDir" in .jig.json to change).`);
      console.log(lines.length ? lines.join('\n') : 'No approved or in-progress plans.');
      for (const d of draftSummary(root)) console.log(d);
      return 0;
    }

    case 'verify': {
      let planPath = flags.plan ? (isAbsolute(flags.plan) ? flags.plan : join(cwd, flags.plan)) : null;
      if (!planPath) {
        const active = activePlans(root);
        if (active.length !== 1) { console.error(`jig verify: ${active.length} active plans; pass --plan <path>`); return 2; }
        planPath = active[0].path;
      }
      let slice = flags.slice ?? null;
      if (!slice && !flags.check) {
        const s = doingSlice((await import('./lib/status.mjs')).readPlan(planPath));
        slice = s?.id ?? null;
      }
      // Under jig run the session's sandbox can't write .git/jig, and the
      // driver records each slice itself after the session.
      const underRun = process.env.JIG_RUN === '1';
      const record = flags.record === 'true' && !underRun;
      if (underRun && flags.record === 'true') console.log('jig verify: under jig run the driver records the evidence after the session, so this runs without --record. Commit the slice with "Verified: by jig run".');
      const res = verifyPlan(root, planPath, { slice, fast: flags.fast === 'true', record, ids: flags.check ? String(flags.check).split(',') : null });
      if (res.error) { console.error(`jig verify: ${res.error}`); return 2; }
      const note = changedNote(res);
      if (note) console.log(`jig verify: ${note}`);
      if (!res.results.length) { console.log('jig verify: no checks matched'); return 0; }
      for (const r of res.results) console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.id} (${(r.ms / 1000).toFixed(1)}s) ${r.cmd}${r.pass ? '' : `\n     ${r.why}`}`);
      const failed = res.results.filter((r) => !r.pass).length;
      console.log(`${res.results.length - failed}/${res.results.length} passed${record ? ' · recorded in the plan Log' : ''}`);
      if (record) console.log(`\nFor the slice commit:\n${trailer(res.results, slice, res.tree)}`);
      return failed ? 1 : 0;
    }

    case 'run': {
      const arg = flags.plan ?? pos[0];
      let planPath = arg ? (isAbsolute(arg) ? arg : join(cwd, arg)) : null;
      if (planPath && statSync(planPath, { throwIfNoEntry: false })?.isDirectory()) planPath = join(planPath, 'PLAN.md');
      if (!planPath) {
        // The one active plan; with none, the one plan there is, so the
        // refusal can say why it won't build it.
        const active = activePlans(root).map((x) => x.path);
        const pick = active.length ? active : findPlans(root);
        if (pick.length !== 1) { console.error(`jig run: ${active.length} active plans; name one: jig run <path to PLAN.md>`); return 2; }
        planPath = pick[0];
      }
      if (!existsSync(planPath)) { console.error(`jig run: no plan at ${relative(cwd, planPath)}`); return 2; }
      const num = (k) => (flags[k] === undefined ? undefined : Number(flags[k]));
      const opts = { budget: num('budget'), maxSlices: num('max-slices'), sliceBudget: num('slice-budget'), timeoutMin: num('timeout'), model: flags.model, dryRun: flags['dry-run'] === 'true' };
      for (const k of Object.keys(opts)) if (opts[k] === undefined) delete opts[k];
      const { runPlan } = await import('./lib/run.mjs');
      return runPlan(root, planPath, opts);
    }

    case 'doctor': {
      const { doctor } = await import('./lib/doctor.mjs');
      if (!inGit && flags.json !== 'true') console.log('note   not a git repository: jig keeps its evidence in .git, and the hooks compare git working trees. Run `git init` first.');
      return doctor(root, { json: flags.json === 'true', ack: flags.ack === 'true' });
    }

    case 'review': {
      const { reviewBrief, formatBrief } = await import('./lib/review.mjs');
      for (const k of ['base', 'pr']) if (flags[k] === true || String(flags[k] ?? '').startsWith('-')) { console.error(`jig review: --${k} needs a ${k === 'pr' ? 'PR number' : 'ref'}`); return 2; }
      if (flags.propose !== undefined) {
        if (flags.record !== undefined || flags.outcome !== undefined) { console.error('jig review: --propose only reads; run --record or --outcome on its own'); return 2; }
        const { proposals, formatProposals } = await import('./lib/review.mjs');
        const p = proposals(root);
        console.log(flags.json === 'true' ? JSON.stringify(p, null, 2) : formatProposals(p));
        return 0;
      }
      if (flags.record !== undefined || flags.outcome !== undefined) {
        const { recordReview, recordOutcome } = await import('./lib/review.mjs');
        let r;
        if (flags.record !== undefined) {
          // --record is a boolean flag for verify, so here its file is the positional.
          const file = flags.record === 'true' ? pos[0] : flags.record;
          if (!file || file === true) { console.error('jig review: --record needs a findings JSON file'); return 2; }
          let input;
          try { input = JSON.parse(readFileSync(isAbsolute(file) ? file : join(cwd, file), 'utf8')); } catch (e) { console.error(`jig review: can't read ${file} (${e.message})`); return 2; }
          r = recordReview(root, input);
          if (!r.error) console.log(r.trailer);
        } else {
          if (flags.outcome === true || !pos[0]) { console.error('jig review: --outcome <finding id> <fixed|wrong|intentional|didnt-matter>, or --outcome <review id> missed --file <path> --note "<what>"'); return 2; }
          r = recordOutcome(root, flags.outcome, pos[0], { file: typeof flags.file === 'string' ? flags.file : null, note: typeof flags.note === 'string' ? flags.note : null });
          if (!r.error) console.log(`recorded: ${flags.outcome} ${pos[0]}`);
        }
        if (r.error) { console.error(`jig review: ${r.error}`); return 2; }
        return 0;
      }
      const b = reviewBrief(root, { base: flags.base ?? null, pr: flags.pr ?? null, blind: flags.blind === 'true' });
      if (b.error) { console.error(`jig review: ${b.error}`); return 2; }
      console.log(flags.json === 'true' ? JSON.stringify(b, null, 2) : formatBrief(b));
      return 0;
    }

    case 'observe': {
      const { observeSummary } = await import('./lib/observe.mjs');
      console.log(observeSummary(root));
      return 0;
    }

    case 'hook': {
      const { runHook } = await import('./lib/hooks.mjs');
      return runHook(pos[0]);
    }

    default:
      console.error(`jig: unknown command "${cmd}"\n\n${HELP}`);
      return 2;
  }
}

main().then((code) => { process.exitCode = code; }, (e) => { console.error(`jig: ${e.stack ?? e}`); process.exitCode = 2; });
