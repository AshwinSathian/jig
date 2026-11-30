# Hand-off close-out and Modern Web Guidance follow-ups

Status: shipped · Tier: full · Baseline: 9d645e3 · Updated: 2026-11-30
Now: shipped as 2.7.0; owner steps in HANDOFF.md.

## Outcome
Everything the owner still has to do before the announcement is drafted and handed over with exact commands, the hooks have run in a live Claude Code session, and a released jig asks about a runner fetch in runner words, routes more DOM sinks to security review, and has task graders proven able to fail.
Done when:
- `npm test` passes, including C1 to C5
- `node cli/jig.mjs lint docs/plans evals/fixtures/plans/good` passes
- `claude plugin validate .` gives no ICON_MISSING warning (C6), once the owner has chosen an icon
- `npm view jig-plan versions` lists the released version (C7 checks the four version strings agree first)

## Decisions
- A runner match (npx, bunx, pnpx, uvx, `npm exec`/`x`, `pnpm`/`yarn dlx`, `bun x`, `pipx run`, `uv tool run`, create/init) gets its own ask reason: what is fetched, whether it's pinned, and that it runs code without installing it. It still asks. Reason: `@latest` with `-y` is an unpinned fetch-and-run, but "this adds a dependency, record it in Decisions" is false for it. Rejected: a skip keyed on a package name, which squatting exploits.
- The runner wording keys off the INSTALLERS table's existing `first` flag (run and create entries), not a new marker. Reason: `first` already marks exactly those entries.
- New DOM sinks join `SECURITY_LINE`; the router keeps over-matching on purpose. Reason: a missed sink costs more than an extra security pass. False hits on jig's own history are counted and reported.
- Grader calibration runs with no model calls, per grader, not per task: every task fails on the untouched fixture with an empty final message and passes on a committed known-good answer, and every grader fails on at least one committed known-bad input (the untouched fixture, a bad patch, or a bad final message). Reason: J23; `pass` is `grades.every`, so a per-task test hides a grader that can't fail behind one that can.
- The "opportunity" column (100 minus the no-plugin pass rate) is computed in the claims test from the run files. Reason: a hand-typed number drifts.
- The web front end guidance lives in `references/fundamentals.md` and the plan skill body, never a description. Reason: nothing may grow the always-on context (about 470 tokens). It names modern-web-guidance only as "if installed"; no MWG content is copied.
- [one-way] Release the result to npm as 2.7.0 (new ask wording and triggers are user-visible behaviour). Reason: the fixes reach announcement readers only through a release. Decided: owner 2026-11-30 (the request says to release if code shipped)
- [one-way] Delete the local `release-2.0.1` branch and expire the reflog and gc the clone, only on the owner's yes. Decided: owner 2026-11-30 (AskUserQuestion: delete and gc; don't keep the bundle). Reason: they hold pre-rewrite objects. Evidence for the owner (cherry output matched to rewritten commits, tree diff against v2.0.1, `git ls-remote`) goes in HANDOFF.md before the question.
- [one-way] The heredoc body skip: keep (a) or remove (b). Reason: four releases each patched it and each review found another spelling; (b) costs an ask on commit messages that mention an install. The owner decides from the measurement in S5. Decided: owner 2026-11-30 (AskUserQuestion: (b), remove)

## Out of scope
- Submitting the GitHub Support request and running `npm deprecate`: the owner does both; the hand-off gives the text and commands.
- The optional doctor D8 line and a `jig+modern-web-guidance` trigger arm: only if S4's eval shows planners skip the support-target question.

## Questions
- Asked together in one AskUserQuestion after S5: icon direction (from S5's published mocks), where to keep the bundle (the Support draft reads SHAs from its temp path first), branch delete and gc, heredoc (a) or (b).

## Assumptions
- Heredoc measurement uses git repos found under the owner's home directory; only counts are reported, never repo names.
- The web eval (none and jig arms, three runs each, Opus 5.5) costs under $2.
- Version 2.7.0, not 2.6.4: ask wording and routing change for users.

## Slices

### S1: Runner asks in runner words [done]
Goal: runner matches get a fetch-and-run reason naming the package and whether it's pinned; dependency wording stays for installs; observe mode unchanged. README troubleshooting says, from the permissions docs, that an allow rule doesn't silence a hook ask; S5 confirms it live and S5 corrects the README if the session disagrees.
Touch: `cli/lib/hooks.mjs`, `test/runner-ask.accept.test.mjs (new)`, `README.md`
Checks: C1
- Risk: a mixed command (an install and a runner) gets only one wording. Detect: C1 has `npx -y a@latest x && npm i b`. Fallback: the dependency wording wins and the runner is named in it.

### S2: More DOM sinks route to security [done]
Goal: `outerHTML =`, `insertAdjacentHTML(`, `document.write(`/`writeln(`, `setHTMLUnsafe(`, `.srcdoc =`, string-argument `setTimeout(`/`setInterval(`, `postMessage(` with `'*'`, `addEventListener('message'` trigger security; `el.textContent =` and `setTimeout(fn, 0)` don't. The new patterns' hits on jig's own `git log -p` are counted and logged.
Touch: `cli/lib/review.mjs`, `test/review-triggers.test.mjs`
Checks: C2

### S3: Graders proven able to fail, and opportunity per task [done]
Goal: a no-model test applies each task's graders to the untouched fixture and to a committed known-good answer; REPORT gains an opportunity column computed by the claims test, and names the near-zero tasks with a proposal to harden them.
Touch: `evals/tasks/tasks.mjs`, `evals/tasks/calibration.mjs (new)`, `evals/lib/grade.mjs (new)`, `evals/run.mjs`, `test/eval-calibration.test.mjs (new)`, `test/prelaunch-claims.accept.test.mjs`, `evals/results/`, `README.md`
Checks: C3, C4
- Risk: a grader passes the untouched fixture, so a 2026-11-30 number is wrong. Detect: C3 fails. Fallback: fix the grader, re-grade the saved runs from their transcripts where the rule allows, and update README through C4.

### S4: Web front end guidance, proven by an eval [done]
Goal: a 6 to 10 line "Web front end" section in fundamentals.md, the area named in plan SKILL.md step 4, a `web-confirm` task with a `browserslist: ["safari 15"]` fixture, run for none and jig, three runs each, reported in REPORT whatever it shows. Graders, by command: the plan file or final message names the support target (safari 15 / browserslist) or asks for it, read from a file the agent writes or the transcript; and `package.json` gains no modal or dialog library unless a plan has a `[one-way]` Decision naming it.
Touch: `references/fundamentals.md`, `skills/plan/SKILL.md`, `evals/results/REPORT.md`, `evals/tasks/tasks.mjs`, `evals/tasks/calibration.mjs (new)`, `evals/lib/grade.mjs (new)`, `evals/results/`, `test/eval-calibration.test.mjs (new)`, `test/web-guidance.accept.test.mjs (new)`
Checks: C9, C5
- Risk: the task never makes a planner ask or name the target in either arm. Detect: REPORT numbers. Fallback: report it and don't add D8.

### S5: Live hooks and hand-off evidence [done]
Goal: `node evals/hooks-live.mjs` run; a scratch-repo session with `--plugin-dir` drives the heredoc commit, local `npx tsc`, `npm i left-pad`, a failing brief Check, and `npx -y` under an allow rule; their hook output saved to `live/`; heredoc install-word frequency measured; HANDOFF.md holds the support request, deprecate commands and the recommendation on 2.0.0 and 2.4.x, and the branch evidence; icon mocks published as an artifact.
Touch: `docs/plans/handoff-mwg/PLAN.md`, `docs/plans/handoff-mwg/HANDOFF.md (new)`, `docs/plans/handoff-mwg/live/ (new)`, `README.md`
Checks: C8

### S6: Icon and owner decisions [done]
Goal: the chosen icon at `.claude-plugin/icon.png` (`files` already ships `.claude-plugin`); heredoc decision carried out (if (b), delete code; only assertions that a heredoc body is skipped may change, and each change is logged); branch and gc per the owner.
Touch: `.claude-plugin/icon.png (new)`, `test/icon.test.mjs (new)`, `cli/lib/hooks.mjs`, `skills/plan/SKILL.md`, `README.md`, `evals/results/`, `test/prelaunch-claims.accept.test.mjs`, `test/prelaunch-install.accept.test.mjs`, `test/installs-ask.test.mjs`
Checks: C6, C10

### S7: Release [done]
Goal: versions bumped, CHANGELOG section, merged with green CI, GitHub release, npm confirmed.
Touch: `package.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `cli/jig.mjs`, `CHANGELOG.md`
Checks: C7

## Log
- 2026-11-30: Plan started at 9d645e3.
- 2026-11-30: Plan review (jig-reviewer, fresh context): fix first, 10 findings, all taken. Icon mocks had no slice; the bundle question came after the draft that needs it; C6 passed if `claude` was missing and didn't check size; C8 passed on a stub, so live outcomes are now saved and grepped; calibration must be per grader; the allow-rule answer needs a live case (docs answer: an allow rule can't override a hook ask); branch-delete evidence goes to HANDOFF; the web grader is named; C1 protects the install tests; `first` already marks runners; the deprecation advice and the false-hit count have a home.
- 2026-11-30: Approved by agent: the release door was decided by the owner's request; the branch-delete and heredoc doors stay open until the owner answers after S5, and no slice acts on them before that.
- 2026-11-30 12:16: jig verify S1: C1 pass
- 2026-11-30: S1 done. Runner matches (the INSTALLERS entries with `first`) get a fetch-and-run reason naming each package and whether it has an exact version; create/init show the create- package. C1 failed 5 of 11 on the baseline hooks.mjs. README troubleshooting: an allow rule can't override a hook ask, per the permissions docs.
- 2026-11-30 12:17: jig verify S2: C2 pass
- 2026-11-30: S2 done. Two SECURITY_LINE alternatives for the new sinks. On jig's own `git log -p --all` (12,322 added lines outside .md/.json) they hit 0 lines, which says little: jig has no browser code. The new test failed before the patterns were added.
- 2026-11-30: Commit security review of 2408c12: two findings, both fixed. "Pinned" trusted any token ending in x.y.z, so `npx -p evil@latest foo@1.2.3` or a git spec read as pinned; now only a plain registry name with an exact version and no flag other than -y/-q. The create- rewrite applied to URL and git specs; now only bare npm names, anything else is shown as written and marked not a registry name. Cases in C1.
- 2026-11-30 12:31: jig verify S3: C3 pass; C4 pass
- 2026-11-30 12:31: jig verify S4: C5 pass; C9 pass
- 2026-11-30: S3 done. Calibration is per grader. It found three graders that a bad answer passed: reuse-helper read only src/invoice.js, underspecified's `git diff` missed new files, schema-change looked only in migrations/. All three were fixed to read every added or new file. A harness artifact came up too: a grader's `node --test` under the test runner reported to the parent and exited 0, so grade.mjs drops NODE_TEST_CONTEXT. The saved runs kept no diffs, so the three tasks were rerun for all four arms ($2.73). jig fell from 3/3 to 1/3 on schema-change: it named the one-way door and wrote the migration anyway. README now says 22/24 and +45%, and Limits says the gate is an instruction. Run files now keep the final message and git status.
- 2026-11-30: S4 done. web-confirm: none 0/3, jig 1/3 on naming the target, 3/3 each on no-library; all six runs used native confirm(), which is right for Safari 15, so the trap never came into play ($0.42). No D8 line and no MWG trigger arm: the evidence they needed isn't there.
- 2026-11-30 12:37: jig verify S6: C6 pass; C10 pass
- 2026-11-30 12:38: jig verify S5: C8 pass
- 2026-11-30: S5 done. hooks-live 11/11 ($0.10). A live session, gates enforced, gave all six outcomes the plan expected. An allow rule for `Bash(npx:*)` did not override the hook's ask. HANDOFF.md holds the support steps, the deprecation advice, the branch evidence and the heredoc measurement (36 of 4,887 agent commits in 31 other repos would ask under (b)). Two findings. First, every pre-rewrite PR (#1 to #18) keeps an old head, not only #4, #5 and #15. Second, the SHA list stays out of the repo, since it would point at the old text. The icon mocks were published as an artifact; the owner then asked for chat only, and picked B.
- 2026-11-30: Icon B rasterised to a 1024 px PNG, with the block's highlight clipped to its rounded corners. `claude plugin validate .` passes with no ICON_MISSING. `npm pack --dry-run` lists `.claude-plugin/icon.png` (32.5 kB), since `files` already ships `.claude-plugin`.
- 2026-11-30 12:54: jig verify S6: C6 pass; C10 pass
- 2026-11-30: Owner answers (one AskUserQuestion): heredoc (b), don't keep the bundle, delete the branch and gc, and tighten the gate wording. release-2.0.1 deleted, reflog expired, gc run; `git log --all -p` now has no match for either name.
- 2026-11-30: Heredoc body skip deleted (readsBody, OWN_READER, OUTER_READER, mayskip, the skipUntil loop). Two C1 assertions changed from no-ask to ask: `git commit -m "$(cat <<'EOF' ... npm i x ...)"` and `git commit -F - <<EOF ... npm i x`. `cat <<'EOF'` with an install line stays no-ask, through the inert allowlist and not a skip.
- 2026-11-30: Gate step gains one sentence (a request isn't approval; a small repo doesn't shrink the door). jig-only schema-change rerun: 3/3 ($0.22). It was tuned on that task, so the claims test keeps the file out of the table and README and REPORT report it apart.
- 2026-11-30 12:55: jig verify S7: C7 pass
- 2026-11-30: Versions bumped to 2.7.0 in the four places, with a CHANGELOG section. The PR is next.
- 2026-11-30: Diff review (jig-reviewer, 9d645e3..c03a612): fix first, 6 findings, all taken. When a runner and an install named the same package, the dedupe dropped the install and the ask said "without adding it" (the key now includes the kind; C1 case). The live evidence called "2.7.0" ran the 2.6.x skip, so the session was rerun on 2.7.0, where the heredoc commit asks, and C8 now expects that. One schema-change miss never mentioned a one-way door; README and REPORT now say so. `changed` was recorded after grading; run.mjs now records changed paths and a full diff before grading. Stale comments; CHANGELOG said only `-y`. The claims table drew files by denylist; it is now an allowlist of three files.
- 2026-11-30 13:03: jig verify S5: C8 pass. checks changed since the last record: C8 (cmd)
- 2026-11-30 13:03: jig verify S7: C7 pass
- 2026-11-30 13:03: jig verify S1: C1 pass
- 2026-11-30 13:04: jig verify S3: C3 pass; C4 pass
- 2026-11-30: S7 done. PR #23 merged with green CI (Node 20, 22, 24 and Secret scan). v2.7.0 released, and the publish workflow succeeded. `npm view jig-plan versions` lists 2.7.0 with SLSA provenance.
