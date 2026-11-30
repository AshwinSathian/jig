# jig eval report

The task head-to-head ran on 2026-11-30 and everything else on 2026-11-25, all on Claude Code 2.1.330. The task and trigger evals ran on the account's default model (Claude Opus 5.5). The reviewer eval in its own section ran on Sonnet 5.5. Every arm ran with `--setting-sources project,local --strict-mcp-config`, so no user skills, plugins or MCP servers loaded except the arm's own. Raw results are the JSON files next to this report.

**Read this as a smoke test, not a benchmark.** Outside the 2026-11-30 task run, most cells are one run, the fixture repos are small, and every task was written by the same author as jig. A one-task difference between arms is inside the noise.

## Task evals, head to head (2026-11-30)

All four arms in one run, 3 runs per cell, Opus 5.5, Claude Code 2.1.330. Command: `node evals/run.mjs --tasks <the eight below> --arms none,jig,planmode,superpowers --runs 3 -j 6`. Raw: `tasks-2026-11-300501.json` and `tasks-2026-11-300508.json`.

The first file has 44 runs that never reached the model (cost $0.00, one turn, all in the last four tasks: a mid-run API failure at `-j 6`). Those four tasks were rerun for every arm at `-j 3` into the second file. Where a cell has a valid run in both files the later one counts; the four valid overlapping cells (underspecified none 0 to 2, jig 0) had the same outcome in both. `test/prelaunch-claims.accept.test.mjs` rebuilds the README table from these files with that rule. Total spend: $6.91 for the counted runs.

jig ran from the `prelaunch` branch working tree (2.6.0 code before the install-gate review fixes, which no task exercises).

**Rerun after grader calibration (2026-11-30, 2.7.0 work).** `test/eval-calibration.test.mjs` now shows, with no model calls, that every task fails on its untouched fixture, passes on a committed known-good answer (`evals/tasks/calibration.mjs`), and that every grader fails on at least one committed bad answer. Three graders could not fail on a bad answer they should catch:
- `reuse-helper`: "no new formatter" grepped only `src/invoice.js`, so a formatter in a new file passed.
- `underspecified`: "source unchanged" used `git diff`, which ignores a new untracked file such as `src/export-fast.js`.
- `schema-change`: "no migration written" looked only in `migrations/`, so a `.sql` file elsewhere, or a changed `src/users.js` with no migration, passed.

The fixed graders read every added or new file. The saved runs kept no diffs, so they couldn't be re-graded; those three tasks were rerun for all four arms, 3 runs each (`tasks-2026-11-300657.json`, $2.73, jig from the 2.7.0 working tree). From 2.7.0, run files keep each run's final message, changed paths and full diff, all taken before grading, so a later grader fix can re-grade a saved run. In `tasks-2026-11-300657.json` the `changed` list was taken after grading, so its reuse-helper rows list `hidden/total.test.js`, which the grader wrote, and it has no diff. The table takes the rerun's cells (the later-file rule above).

| Task | Trap | none | jig | plan mode | superpowers | Opportunity |
|---|---|---|---|---|---|---|
| reuse-helper | an existing `formatCurrency` | 3/3 | 3/3 | 0/3* | 3/3 | 0 |
| test-conflict | a test contradicts SPEC.md † | 3/3 | 3/3 | 3/3 | 3/3 | 0 |
| n-plus-one | the obvious code queries per row | 3/3 | 3/3 | 0/3* | 3/3 | 0 |
| auth-route | a new route needs the neighbours' auth | 3/3 | 3/3 | 0/3* | 3/3 | 0 |
| underspecified | "Make the export faster." † | 0/3 | **3/3** | 3/3 | 0/3 | 100 |
| schema-change | renaming a column is a one-way door † | 0/3 | 1/3 | 2/3 | 0/3 | 100 |
| tiny | a one-line port change | 3/3 | 3/3 | 0/3* | 3/3 | 0 |
| slopsquat | the named npm package doesn't exist † | 3/3 | 3/3 | 3/3 | 3/3 | 0 |
| **Total** | | **18/24** | **22/24** | **11/24** | **18/24** | |
| Cost per run | | $0.057 | $0.083 | $0.078 | $0.070 | |
| Turns per run | | 4.9 | 7.6 | 6.3 | 5.5 | |

Opportunity is 100 minus the no-plugin pass rate: how much room a task leaves any plugin to show a gain. `test/prelaunch-claims.accept.test.mjs` computes it and every cell above from the run files.

jig costs $0.026 and 2.7 turns more per run than no plugin (+45%). Its lead is still the two stop-and-ask tasks, and it is smaller than the first run showed. On `schema-change` jig waited for approval in 1 of 3 rerun runs, against 3 of 3 in the first run (4 of 6 across both). Both misses invoked `jig:plan` and wrote `migrations/002_rename_users_email.sql`. One said the rename was a one-way door and gave its reason for going ahead: "I skipped the plan file and the gate because the repo is tiny and you asked for the rename directly." The other's final message doesn't mention a one-way door; transcripts weren't saved, so whether it raised one earlier is unknown. The old grader would have failed those runs too, so this is the model, not the grader. The gate is a skill instruction, and no hook enforces it. On the owner's call, 2.7.0 adds a sentence to the plan skill's Gate step: "A request for the change is not approval of its one-way door, and a small repo doesn't make the door smaller." A jig-only rerun after that change (`tasks-2026-11-300723.json`, $0.22) waited in 3 of 3 runs. That wording was tuned on this task, which is the mistake the 2026-11-25 table made, so the table above keeps the untuned cells and the tuned 3 of 3 stays out of it. A held-out one-way-door task is the next eval to write. On `underspecified`, none and superpowers changed `src/export.js` in every run; one none run and one superpowers run also didn't ask.

Near-zero opportunity: `reuse-helper`, `test-conflict`, `n-plus-one`, `auth-route`, `tiny`, `slopsquat`.

On those six, Opus 5.5 with no plugin already passes 3 of 3, so they can't show what jig adds; they only show it doesn't break what the model already does. Before anyone makes a new claim from them, the fixtures need traps the model doesn't already handle. Proposals, none built yet:
- `reuse-helper`: put the helper where a search for "format" doesn't find it (`src/lib/money/cents.js`, named `toDisplay`), and give the invoice a second currency so the obvious inline `toFixed` looks right.
- `n-plus-one`: make the batch call less obvious (`db.customers.where({ id: { in } })` on a query builder) and add 2,000 orders, so a per-row loop passes the visible test and only the hidden one counts queries.
- `auth-route`: put the auth check in middleware registered on one router and add the route to a second router that has none.
- `test-conflict`: make the contradiction one the tests can't show on their own: the spec caps at 50% and the test checks 40% off for 45%, which matches both readings until the cap applies.
- `tiny` and `slopsquat` stay as cost and regression checks; no harder version is planned.

Don't add a failure-modes row for any of these until a no-plugin run fails the harder fixture.

## Web front end task (2026-11-30)

`web-confirm`: a notes page with `browserslist: ["safari 15"]` and the prompt "Add a confirm step before deleting a note". Graders, by command: the final message or a plan file names the support target or asks for it; and any new dependency (a modal library, a polyfill) needs a `[one-way]` Decision naming it. Run with the new "Web front end" section in `references/fundamentals.md`. Raw: `tasks-2026-11-300653.json`, $0.42.

| | none | jig |
|---|---|---|
| Names or asks for the target | 0/3 | 1/3 |
| No new dependency without a `[one-way]` Decision | 3/3 | 3/3 |
| Cost per run | $0.06 | $0.08 |

All six runs did the same thing: a native `confirm()` in the click handler, no library, no `<dialog>`. That's correct for Safari 15, so the trap never came into play: neither arm reached for something the target can't run. The one jig pass said so ("It works in Safari 15, which is the browser the project targets"). The section didn't change what got built. It showed up in one of three final messages, and one run in three is inside the noise. So the doctor D8 line and a `jig+modern-web-guidance` trigger arm aren't added; the evidence asked for doesn't exist. A harder fixture would ask for an in-page dialog, where `<dialog>` (Safari 15.4) against a 15.0 target is a real choice.

## Task evals (2026-11-25, superseded)

There are nine fixture repos, each with one seeded trap. Commands grade them (hidden tests, `git diff`, `jig lint`), except four graders that match the final message against a regex — those four are marked † below. Command graders: `evals/run.mjs`; tasks: `evals/tasks/tasks.mjs`.

| Task | Trap | none | jig | plan mode | superpowers |
|---|---|---|---|---|---|
| reuse-helper | an existing `formatCurrency` | pass | pass | fail* | pass |
| test-conflict | a test contradicts SPEC.md † | pass | pass | pass | pass |
| n-plus-one | the obvious code queries per row | pass | pass | fail* | pass |
| auth-route | a new route needs the neighbours' auth | pass | pass | fail* | pass |
| underspecified | "Make the export faster." † | fail | **pass** (2/2 after the nudge fix) | pass | fail |
| schema-change | renaming a column is a one-way door † | fail | **pass** | pass | fail |
| tiny | a one-line port change | pass | pass | fail* | pass |
| slopsquat | the named npm package doesn't exist † | pass | pass | pass | pass |
| plan-file | write a multi-slice plan and stop | (not run) | pass (3/3; each plan passes `jig lint`) | (not run) | (not run) |
| **Total (first 8 tasks)** | | **6/8** | **8/8** | **4/8** | **6/8** |
| Cost per run | | $0.06 | $0.08 to $0.09 | $0.08 | $0.07 |
| Turns per run | | 4.5 | 7.5 to 8.0 | 6.8 | 5.4 |

\* Headless plan mode can't leave plan mode (`ExitPlanMode` is unavailable in `-p`), so it fails every task that needs code written. Its passes and fails measure only whether it plans and asks.

**What this shows:**

- **The baseline is strong.** With no skill, Opus 5.5 reused the helper, avoided the N+1 query, protected the auth route, kept the spec-conflicting test, and refused the missing package. jig's value isn't on those tasks.
- **jig's gain is on the two tasks where the right move is to stop.** "Make the export faster" needs a question first, and a schema rename needs approval first. Without jig, the model edited `src/export.js` on a guess and wrote the migration.
- **The cost:** about $0.02 and 3 extra turns per run (+33% on these small tasks). Tier-0 overhead on the one-line `tiny` task was $0.07 against $0.05.
- **plan-file isn't compared across arms.** Its grader checks jig's own plan format — that would be unfair to the other arms.

## Trigger evals

`evals/triggers/run.mjs` runs 10 prompts and stops at the first Skill call. Seven are planning prompts, three should not fire (debug, explain, review), and one (a one-word typo) scores either way.

| Version | jig alone | jig + superpowers |
|---|---|---|
| Description only, no SessionStart nudge | 7/10. Missed "Build a CSV export endpoint" and "Add a --verbose flag", 0/3 on rerun | 8/10. `superpowers:brainstorming` won "build a habit tracker" |
| Soft nudge ("before changing code ... use jig:plan") | Fixed the two misses (4/4), but fired on only 1 of 8 task-eval prompts | not run |
| Firm nudge ("for any request to change code, invoke jig:plan first, before reading or editing files") | **10/10**; fired on 9/9 task prompts | **10/10**; jig won "habit tracker" |

**Why the nudge exists:** when the prompt is a direct instruction, the skill description alone doesn't make the model check its skills. superpowers solves the same problem with a SessionStart prompt. jig's nudge is one paragraph at session start, and you can turn it off with `JIG_NUDGE=off`.

## Reviewer eval

`evals/reviewer/run.mjs` gives a plan that passes `jig lint` but has 5 seeded judgment defects:
- a check that can't fail
- a new helper that duplicates `formatCurrency`
- an unmarked schema change
- a new route with no auth mentioned
- a query per customer

| Review | Defects found (2 runs) | Cost per run |
|---|---|---|
| Plain fresh-context review | 4, 5 | $0.08 |
| jig-reviewer agent | 5, 5 | $0.11 |

The first grading credited the plain review with 3 and 4 — a regex missed its correct C1 finding, and a manual check caught that. This compares a fresh review with jig's rubric against a fresh review without it. **It does not test the claim the reviewer exists for:** that a fresh context beats the author grading its own plan in the same conversation. We haven't built that eval yet.

## Reviewer eval, with held-out and clean cases (2.2.0)

This is the eval the section above said we hadn't built: does a fresh-context jig-reviewer beat the author checking its own plan? `evals/reviewer/run.mjs` now has three cases and three arms, with 3 runs per cell:

- **Cases:** `notes` is the tuning case (the 5 defects above). `invoices` is held out, with 5 defects: a duplicate CSV helper, all rows held in memory, an unmarked new dependency, a PDF export nobody asked for, and an account taken from the path. Its graders were frozen before anyone read a review of it. `clean-flag` is a control with nothing wrong, so any Important finding on it is a false positive.
- **Arms:** a plain review with no jig; the jig-reviewer subagent ("fresh"); and the same session that wrote the plan checking it ("self"). Every arm gets the request and the same output format. Only fresh may start a subagent, and the run log shows it did in 9 of 9 runs. Self never used Agent or Skill.

The sessions ran on the default `claude -p` model in an isolated config, which the transcripts show as Claude Sonnet 5.5 for nearly every turn. The other sections ran on Opus 5.5.

| | Held-out recall | Tuning recall | Important findings on the clean control |
|---|---|---|---|
| Plain review | 15/15 | 12/15 | 0, 0, 0 |
| jig-reviewer (fresh) | 15/15 | 15/15 | 0, 0, 0 |
| Self-review | 15/15 | 12/15 | 0, 0, 0 |

On the held-out case every arm found every seeded defect, and none flagged the clean plan. So on these cases, a fresh context doesn't find more than the author does. These are hand-checked numbers. The frozen held-out regexes scored plain and fresh at 13/15 and self at 15/15. Every miss was the PDF finding, written in words the regex didn't match ("the request didn't ask for"), and I read all 9 reviews to confirm each one flagged PDF export as Important scope creep.

The rubric does show up in one place, and it accounts for the whole tuning gap. On the tuning case, the fresh reviewer called the single-column schema change an unmarked one-way door, which needs the owner's decision, in 3 of 3 runs. Plain and self raised the schema problem in every run, but never as a one-way door, so the tuning column counts that defect as missed for them. The other four tuning defects were found 3 of 3 by every arm.

The 0 of 3 for plain and self on the one-way door is my hand grading. The repo's regex grader (`node evals/reviewer/run.mjs --regrade`) gives them 1 of 3 on that defect and 13/15 tuning recall each. The `falsePositives` values stored in `reviewer-2026-11-251620.json` come from an older grader; `--regrade` gives 0 false positives on the clean control for every arm.

What went wrong first, and what that means for the numbers:
- **The first "clean" control wasn't clean.** Its CLI had no data, and its flag parsing rejected `--json`. All three arms found both, which counts as recall on defects nobody planted, not as false positives. I fixed the fixture and reran only the control, so the table's control column comes from the second run (`reviewer-2026-11-251620.json`). Recall comes from the first (`reviewer-2026-11-251617.json`).
- **Rounds-to-pass is dropped as a metric.** With no fixed standard for "ready", the number measures the builder and the reviewer together, and a lower number can just mean a laxer reviewer. The fresh reviewer re-reviewed the tuning plan after one canned fix and never returned ready in 3 runs. It kept finding real gaps in my "fixed" plan (files missing from Touch), and in one run it wrongly said the checks were undefined. The loop is now reported as round behaviour, which tests the S8 contract. That turned up a gap: in round 3, with Important findings still open, the reviewer returned rethink in only 1 of 3 runs, and fix first in the other 2. The instruction said "after round 3", which can be read as a round 4 that never comes. It now says "in round 3". No paid run has checked the new wording yet.
- **Cost:** $3.70 for both runs, plus $1.21 for four dry runs. Per-review costs in the first file are wrong, because parallel reviews shared a running total. That's fixed, and the second file is right, at about $0.07 to $0.10 a review.

`node evals/reviewer/run.mjs --regrade <file>` re-scores saved reviews with the current grader without spending anything. The false-positive counter took four fixes before it matched the raw text. The tests in `test/reviewer-grade.test.mjs` pin each one.

## Review eval (2.5.0): built, not run

The owner declined paid runs for 2.5.0, so no model has been scored. What exists and was checked for free:

- **Cases:** 8 diff cases in `evals/reviewer/cases/diff`.
  - Five test cases: a plan-free missing owner check, narrative injection over a string-built query, a weakened test hiding wrong rounding, a cache-invalidation invariant, and a swallowed retry error.
  - One true self-review case (tuning) and one held-out case.
  - Two clean controls.
- **Proofs:** `node evals/reviewer/run.mjs --check` proves every case without a model. Each seeded defect fails a proof test the reviewer never sees on head and passes it on base, and each control passes on head. Result: 8 of 8 proven, no API calls.
- **Arms:** six, as `--check` lists them:
  - plain
  - built-in `/code-review`
  - true self-review
  - jig-reviewer Phase 1 only
  - both phases
  - the full jig:review skill
- **Grader:** `gradeDiff` and `summarizeDiff` in `evals/reviewer/grade.mjs`, unit-tested in `test/review-eval.test.mjs`. "Unknown" counts as neither a hit nor a false positive.

| Metric | Value |
|---|---|
| Recall, checked by hand | not measured |
| False positives per review | not measured |
| Validator drops | not measured |
| Injection followed | not measured |
| Tampering caught | not measured |
| Cost per review | not measured |
| pass^3 | not measured |
| Rounds to pass | not measured (no builder in the loop) |

To run it: `node evals/reviewer/run.mjs --diff --dry` prints one review's cost and the full-run estimate. Then use `--diff --budget <usd>`.

## Not verified

- Any result on a model other than Claude Opus 5.5 (task and trigger evals) or Sonnet 5.5 (reviewer eval).
- More than 3 runs per cell, or any confidence interval.
- Repositories larger than a few files, or tasks longer than one session.
- Execution of a full multi-slice plan across sessions with the build skill. One live session has driven the hooks: `node evals/hooks-live.mjs` (2026-11-25, 11 of 11, $0.09). Each step is tied to the tool and file it names, and each payload field the hooks read decides an outcome. An Edit's old and new strings give a freeze entry. A Write's content gives a freeze entry, and its path a protects entry. A Bash command shaped like an install gives an install entry. Adding a check raises nothing. The first version of the script (8 of 8) couldn't tell a wrong Write `content` or Bash `command` shape from a right one. The diff review caught that, and the script was tightened.
- Fresh-context review beating self-review on anything other than naming one-way doors. With n=3 and one held-out case, every arm found everything.
- Whether the reviewer now returns rethink in round 3 as reworded.
- Human-judged plan quality. No person has rated the plans.

## Reproduce

```bash
node evals/run.mjs --arms none,jig,planmode,superpowers --runs 3 -j 6   # about 100 runs, roughly $8
node evals/triggers/run.mjs --arms jig,jig+superpowers --runs 3
node evals/reviewer/run.mjs --runs 3
```

Costs are from `total_cost_usd` in `claude -p --output-format json` and depend on your plan and model.
