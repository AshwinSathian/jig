# Verification loops

Status: building · Tier: full · Baseline: 9bffbb5 · Updated: 2026-11-25
Now: 2.2.0 PR open on verification-loops-2.2.0. Plan stays building: C20 needs the reviewer eval run, and C11 needs the owner to approve rewording it (it pins version 2.1.0). Release v2.1.0 not yet created.

## Outcome
jig closes the five gaps in [the verification review](../../research/2026-11-verification-review.md): a slice can't loosen its own checks without a person seeing it, evidence is tied to the working tree, failing checks get three rounds and then go to the owner, check commands can't retry or swallow failure, and every slice commit says how it was verified. 2.2.0 adds end-to-end check kinds, reviewer rounds, a diff-triggered checklist and a reviewer eval with clean controls.
Done when:
- `jig verify --plan docs/plans/verification-loops/PLAN.md` passes every check (C1 to C25, R2 to R11)
- `gh pr checks` shows Test 20/22/24 and Secret scan passing on the 2.1.0 and 2.2.0 PRs
- `npm view jig-plan version` prints 2.2.0 after the owner's release, and `npm audit signatures` passes in a scratch dir

## Decisions
- The checks.json freeze compares by check id: new ids and new `protects` entries pass silently; a removed id, a removed `protects` entry, or any change to `cmd`, `expect`, `kind`, `timeout_s`, `fast` or `slice` asks. An edit whose result doesn't parse asks. Reason: build step 2 adds checks every slice, so a blanket ask would fire constantly.
- `jig verify` stores a hash of each check's frozen fields and its sorted `protects` list. It names any check whose hash changed, or that lost a `protects` entry, compared with the plan's previous record. When there's no earlier record, it compares with `git show HEAD:<checks.json>` and says which one it used. Reason: Bash edits skip the hook. Reporting only removals keeps added protected files quiet. Rejected: the plan's Baseline commit, because it predates the checks, and the approval commit, because nothing records it.
- The Stop hook compares **tree ids only**. `HEAD` is recorded for the trailer but not compared. Reason: the build skill commits after verifying, so comparing `HEAD` would make every committed slice stale.
- The tree id is a sha256 over `git ls-files -z --cached --others --exclude-standard`: each path with its type and raw bytes, leaving out plan Markdown files and keeping checks.json. Git runs through `git.mjs`. When git fails and the tree comes back null, the hook falls back to the `editedAt` logic. The tree is computed after the checks run, so build output a check writes doesn't make its own record stale. Reason: the first version used `git add -A` into a temporary index with `git write-tree`, and that runs clean filters from `.git/config`, which is a command the hook would run outside the sandbox (shown by a test). Hashing with `ls-files` runs no filters, writes no objects and takes no index lock. It measured 130 ms p50 on work-monorepo. Changed 2026-11-25, see Log.
- SessionStart stores the tree id only if the session has none yet. Reason: its matcher includes `resume` and `compact`, and overwriting the id there would forget changes made earlier in the session.
- The "can't fail" rule (`|| true`, `; exit 0`, `|| :`) gets its own id, J23, as a lint error, and doesn't extend J17. Reason: J17 comes from `validateChecks`, which the edit hook also calls and fails closed on, so every edit in the repo would ask. Retries and sleeps are J22, a warning.
- Observe mode ships in 2.1.0. `JIG_GATES=observe` covers every gate, and `JIG_GATES=observe:freeze,tree,rounds` covers only the named ones (gate names: `protects`, `install`, `freeze`, `tree`, `rounds`). The guard skill's observe-first guidance stays in 2.2.0. Reason: the 2.1.0 dogfood runs the new gates in observe mode, so the code has to exist by then, and naming gates lets one new gate start in observe mode while the old ones keep enforcing. This moves part of row 9 into the first milestone.
- A `rules` gate asks before edits to REVIEW.md, CLAUDE.md, `.claude/**` and `.github/workflows/**`. It ships observed by default in 2.1.0, whatever `JIG_GATES` says, until the owner decides from the observe log whether it enforces. Reason: owner's answer, observe first.
- The dogfood drives the working-tree hooks with scripted hook payloads on the work-monorepo clone (an Edit that loosens a check, a Bash-only change, repeated failures, rule-file edits), not headless Claude sessions. Reason: the owner declined that API spend. The observe log then measures false positives on those payloads only, not on a real session.
- Every slice has its own `npm test` regression check (C2, R2 to R11), and a new lint warning, J24, flags a slice whose `Checks:` line names another slice's check. Reason: `jig verify` selects checks by `slice`, so a check that S1 owns never runs in S2.
- Severity rename (blocker/major/minor to Important/Nit/Pre-existing). Reason: the review's source. The reviewer eval grades topics by regex and doesn't parse severities, so its graders don't change. S8 checks that.
- Dogfood runs on a `git clone --local` of work-monorepo in the scratchpad. Reason: hooks write `.git/jig` state and the fingerprint writes blobs, and the owner asked for work-monorepo to stay read-only. A clean checkout gives the same tree (it had 0 changed files at survey).
- [one-way] Publish 2.1.0 and 2.2.0 to npm. Reason: published versions can't be reused. The owner merges and releases; I open the PRs. Decided: owner 2026-11-25

## Out of scope
- `/goal`, Claude Approvals, PR Steward, `/ship`, moving acks, chaos loops and multi-agent voting, which the review checked and left out.
- Closing jig-v2 S5. It stays `[doing]`, so every `jig verify` here passes `--plan`.

## Questions
- None. Answered 2026-11-25: rule files get an observe-first gate, and the dogfood skips API spend.

## Assumptions
- PreToolUse input shapes: Edit has `old_string`, `new_string` and `replace_all`; Write has `content`; MultiEdit has `edits[]`. An Edit whose `old_string` isn't in the file stays silent, because the tool fails on its own.
- Rounds count per plan and per check id, from that check's last passing record. Each new failing record blocks once, and from round 3 on the reason says to stop and report to the owner.
- Evidence written before 2.1.0 has no tree id. The hook treats it as stale and says so.
- Outside git, the Stop hook keeps the `editedAt` timestamp logic.
- Skill and agent text checks are `grep` presence checks. They show the rule is written down, not that a model follows it. S10 is the only behavioural test of the reviewer.
- I skip a `mutation` check on the freeze diff. Each frozen field gets its own test case, so removing any one comparison fails a test.

## Slices

### S1: Freeze checks.json [done]
Goal: an Edit, Write or MultiEdit that loosens an existing check asks while the plan is approved or building; additions are silent; `jig verify` records per-check hashes and names changed checks in its output and Log line. First test reproduces gap 1 on the current code.
Touch: `cli/lib/hooks.mjs`, `cli/lib/checks.mjs`, `cli/lib/verify.mjs`, `cli/jig.mjs`, `test/freeze.test.mjs (new)`, `test/helpers.mjs (new)`, `test/hooks.test.mjs`
Note: `test/helpers.mjs` takes `hook()` and `planRepo()` out of `hooks.test.mjs`. `tempRepo` stays in `verify.test.mjs`.
Checks: C1, C2
- Risk: real Edit payloads differ from the assumed shape. Detect: a `claude --plugin-dir .` run in an isolated config dir that loosens a check gets no ask. Fallback: ask on any checks.json edit whose result can't be computed.

### S2: Evidence fingerprint [done]
Goal: evidence records carry `head` and `tree`; the Stop hook blocks when the tree differs from both the session-start tree and the last evidence, including when code changed only through Bash. First test reproduces gap 2.
Touch: `cli/lib/git.mjs`, `cli/lib/verify.mjs`, `cli/lib/hooks.mjs`, `test/fingerprint.test.mjs (new)`, `evals/hook-timing.mjs (new)`
Checks: C3, C4, R2
- Risk: hashing every file is slow on a repo with large untracked files. Detect: `evals/hook-timing.mjs` exits 1 when p50 reaches 1000 ms (C4); S6 and S11 run it with `JIG_TIMING_REPO` set to the work-monorepo clone. Fallback: skip files whose size and mtime match the last run, cached in `.git/jig`.

### S3: Three rounds [done]
Goal: the Stop hook blocks once per new failing record, and at round 3 says to stop and report the three attempts; build step 4 says the same. First test reproduces gap 3.
Touch: `cli/lib/hooks.mjs`, `cli/lib/verify.mjs`, `skills/build/SKILL.md`, `test/rounds.test.mjs (new)`
Checks: C5, C6, R3

### S4: Flaky checks and Verified trailer [done]
Goal: lint warns on retry and sleep in a check (J22), errors on a check that can't fail (J23), and warns on a slice that lists another slice's check (J24); `jig verify --record` prints a `Verified:` line; build step 5, failure-modes.md and team.md carry the rules.
Touch: `cli/lib/lint.mjs`, `cli/lib/verify.mjs`, `cli/jig.mjs`, `test/lint.test.mjs`, `test/verify.test.mjs`, `skills/build/SKILL.md`, `references/failure-modes.md`, `references/team.md`, `references/plan-format.md`
Checks: C7, C8, C9, R4

### S5: Observe mode [done]
Goal: with `JIG_GATES=observe`, every ask or block is appended to `.git/jig/observe.jsonl` and the hook prints nothing. With `observe:<gates>`, only the named gates are observed, and the rest still ask. Context-only output is unchanged. The `rules` gate exists and is always observed.
Touch: `cli/lib/hooks.mjs`, `test/observe.test.mjs (new)`, `evals/dogfood-hooks.mjs (new)`
Checks: C10, R5

### S6: Dogfood and release 2.1.0 [done]
Goal: doctor, lint and the hooks in observe mode run on the work-monorepo clone; a Log line starting "observe-mode dogfood 2.1.0" gives the observe event count, false positives and hook p50; versions are bumped, the CHANGELOG and README are updated where behaviour changed, and the PR is open with CI green.
Touch: `package.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `cli/jig.mjs`, `CHANGELOG.md`, `README.md`, `evals/dogfood-hooks.mjs (new)`
Checks: C11, C12, C24, R6

### S7: Running the change [done]
Goal: `e2e` and `differential` are check kinds; doctor reports D7 (with the level chosen from the jig and work-monorepo runs); fundamentals.md has the four property shapes and the differential rules; the plan-mode reviewer asks for one real-system check per user-visible slice.
Touch: `cli/lib/checks.mjs`, `cli/lib/doctor.mjs`, `test/doctor.test.mjs`, `references/fundamentals.md`, `references/plan-format.md`, `agents/jig-reviewer.md`, `skills/guard/SKILL.md`, `skills/plan/SKILL.md`
Checks: C13, C14, C15, R7

### S8: Reviewer rounds [done]
Goal: jig-reviewer takes earlier findings and a last-reviewed commit, reviews only the new diff after round 1, never repeats a finding, flags the class of a bug, returns `rethink` after round 3, and uses Important / Nit / Pre-existing; build step 4 passes it what it needs.
Touch: `agents/jig-reviewer.md`, `skills/build/SKILL.md`, `evals/reviewer/run.mjs`
Checks: C16, C17, R8

### S9: Diff-triggered checklist and observe-first [done]
Goal: diff mode applies `When: · Check: · Source:` entries from `git show <Baseline>:REVIEW.md`; the guard skill proposes entries with the three-part bar, leaves the commit to the owner, adds pruning, and recommends observe mode for new gates.
Touch: `agents/jig-reviewer.md`, `skills/guard/SKILL.md`, `references/mechanisms.md`
Checks: C18, R9

### S10: Reviewer eval with controls [done]
Goal: grading moves to `evals/reviewer/grade.mjs`, with recall, false positives on clean controls and rounds-to-pass; the eval has separate tuning and test cases and self-review and fresh-review arms; the dry-run cost is reported, the owner agrees to the full run, and the result goes into REPORT.md.
Touch: `evals/reviewer/run.mjs`, `evals/reviewer/grade.mjs (new)`, `evals/reviewer/cases/ (new)`, `test/reviewer-grade.test.mjs (new)`, `evals/results/REPORT.md`
Checks: C19, C20, R10
- Risk: the self-review arm isn't really self-review, because a pasted plan isn't the session's own work. Detect: the arm's transcript shows it treating the plan as someone else's. Fallback: the session writes the plan from the request in the same run, reviewed against defects that appear in its own output, and the report labels the arm.

### S11: Dogfood and release 2.2.0 [done]
Goal: same as S6 for 2.2.0 (Log line "observe-mode dogfood 2.2.0"), plus D7 on the work-monorepo clone and on jig.
Touch: `package.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `cli/jig.mjs`, `CHANGELOG.md`, `README.md`
Checks: C21, C22, C23, C25, R11

## Log
- 2026-11-25: Plan started at 9bffbb5.
- 2026-11-25: Survey. 69 tests pass in 4.0 s. A fingerprint spike on work-monorepo (2,805 tracked files, clean) took 364 ms cold and 93 ms warm with an empty temp index, and 112 to 118 ms with a copied index, giving the same tree. Changes to the design brief, from the code: tree-only comparison (commits move HEAD), tree computed after the checks run, session-start tree stored once, J23 split from J17, observe mode moved to 2.1.0, and the reviewer eval graders don't parse severities.
- 2026-11-25: jig-reviewer plan review: fix first, 10 findings, all applied. Each slice gets its own regression check, and J24 is added. The verify freeze falls back to HEAD and tracks `protects` removals. Observe mode can name gates. C4 enforces 1000 ms. The temp index is per process, and a null tree falls back to `editedAt`. Added a filter risk, version checks in C11 and C21, and dogfood Log checks C24 and C25. `helpers.mjs` holds only the hook helpers.
- 2026-11-25: Owner approved the plan. Answers: the rule-file gate goes observe-first (the `rules` gate, always observed in 2.1.0), and the observe-mode dogfood uses no headless sessions, so it drives the hooks with scripted payloads. The reviewer eval still needs the owner's yes after its dry run.
- 2026-11-25 19:27: jig verify S1: C1 pass; C2 pass
- 2026-11-25 19:29: jig verify S1: C1 pass; C2 pass
- 2026-11-25: S1 done. Gap 1 reproduced first: 5 of 7 new freeze tests failed on 9bffbb5, including a plain Edit that loosened C1's `cmd`. The pre-edit hook now applies the Write, Edit or MultiEdit to checks.json in memory and asks when a check is removed, a frozen field changes or a `protects` entry is dropped. Evidence records carry per-field hashes, and `jig verify` names loosened checks against the last logged record (or HEAD). The jig-reviewer diff pass found 5 issues, all fixed: a plain verify could absorb a Bash edit before the Log saw it (now compared against records that wrote a Log line), an unreadable HEAD checks.json was silent, the replace_all test passed vacuously, and `lastEvidence` parsed the whole file. The payload shapes were checked against the Claude Code hooks docs, not a live run, because the owner declined API spend.
- 2026-11-25 19:31: jig verify S2: C3 pass; C4 pass; R2 pass
- 2026-11-25 19:34: jig verify S2: C3 pass; C4 pass; R2 pass
- 2026-11-25 19:35: jig verify: C4 pass
- 2026-11-25: S2 done. Gap 2 reproduced first: 5 of 8 new fingerprint tests failed on ac794f4, including a session that changed `src/a.js` with no Edit hook and stopped unblocked. Evidence now records `head` and `tree`, and the Stop hook blocks when the tree moved since session start (or an Edit ran) and differs from the last evidence. A commit after verifying leaves the evidence current. Design change: a background security review and the diff reviewer both flagged that `git add` into a temp index runs `.git/config` clean filters outside the sandbox, and a scratch repo confirmed it, so the tree is hashed from `git ls-files` in Node instead. The diff review also found that excluding the whole plans directory hid checks.json edits (now only PLAN.md files are left out), and that sessions starting before a plan was active never got a start tree (now taken at the first PreToolUse call too). Hook timing (fresh node process computing the tree): jig 41 ms p50, work-monorepo clone 133 ms p50 and 142 ms max, against a 1000 ms budget.
- 2026-11-25 19:36: jig verify S1: C1 pass; C2 pass
- 2026-11-25: S1 follow-up from a background security review of `ac794f4`. Four fail-open paths were each reproduced by a new test before the fix. A check id such as `constructor` resolved on the object prototype and threw inside the hook, so snapshots now use null-prototype objects and `Object.hasOwn`. An Edit the hook can't apply now asks. A path spelled in another case is matched by inode. An edit that moves an active plan out of approved or building (for example to draft) asks, since that would lift the freeze. Marking a plan shipped now asks once, which is the owner's call anyway.
- 2026-11-25 19:38: jig verify S3: C5 pass; C6 pass; R3 pass
- 2026-11-25: S3 done. Gap 3 reproduced first: 4 of 5 new rounds tests failed on 77d744d, including a second failing verify in one session that got no block. The Stop hook now counts consecutive failing records per check, for this plan only, back to that check's last pass. Each new failing record blocks once. At round 3 the reason says to stop, report each attempt and the current error to the owner, and not try again. Evidence records keep the failure reason (200 chars) so the hook can quote it. Build step 4 states the same rule.
- 2026-11-25 19:40: jig verify: C1 pass; C3 pass; C5 pass
- 2026-11-25: S2 follow-up from two background security reviews. An unreadable untracked file made `treeId` throw before the protected-test check ran, so the pre-edit hook failed open. A new test reproduced it. Each file is now hashed in its own try (unreadable files by size and mtime), FIFOs and devices are never opened, and the start tree is taken after the protection checks. An Edit to an active PLAN.md that the hook can't simulate now asks, matching checks.json.
- 2026-11-25: S3 diff review: ready, 5 minor findings, all applied. `cli/lib/verify.mjs` is added to S3's Touch, because evidence records now keep the failure reason. Rounds are now counted per active plan from that plan's own current record. Before, a later verify of a second plan hid the first plan's round 3, which this repo would hit with jig-v2 also in progress. The cross-plan test now fails without the fix. A dead regex alternative is removed. The round-3 reason allows continuing when the owner says so. A ponytail note marks the full evidence parse.
- 2026-11-25 19:41: jig verify S3: C5 pass; C6 pass; R3 pass
- 2026-11-25 19:42: jig verify S4: C7 pass; C8 pass; C9 pass; R4 pass
- 2026-11-25 19:43: jig verify S4: C7 pass; C8 pass; C9 pass; R4 pass
- 2026-11-25: S4 done. Seven new lint mutations failed before the rules existed. J22 warns on a check that retries or sleeps, J23 errors on one that can't fail (`|| true`, `|| :`, `; exit 0`), and J24 warns on a slice that lists another slice's check. The mutation table takes an optional level for warnings. J24 found four such cases in jig-v2's plan, which are left as warnings because that plan is out of scope. `jig verify --record` prints a `Verified:` line for the commit, and build step 5, failure-modes.md, team.md and plan-format.md carry the rules.
- 2026-11-25: S4 diff review: fix first, 6 findings, all taken. J23 now looks only at how a command ends, so a cleanup step such as `pkill x || true; npm test` passes. It also catches `|| echo`, `; true`, a trailing comment, and a pipe into `tail`, `head` or `tee` without `pipefail`. J22 no longer matches tests named "retry". It adds `retries=N`, `while …; do` and `for …; do … break`. Eight negative commands and seven new mutations cover these cases. The trailer keeps the owner's `(tree <short>)` format, and team.md says the value is jig's fingerprint, not a git tree id.
- 2026-11-25 20:03: jig verify S4: C7 pass; C8 pass; C9 pass; R4 FAIL (exit 1 (expected 0): })
- 2026-11-25 20:04: jig verify S4: C7 pass; C8 pass; C9 pass; R4 pass
- 2026-11-25: The first S4 re-verify above failed R4 because `npm test` picked up S5's untracked `observe.test.mjs`, which fails until S5 lands. I moved it aside and verified again (the line above). The fix commit was amended so its trailer reports that run.
- 2026-11-25 20:05: jig verify S5: C10 pass; R5 pass
- 2026-11-25: S5 done. Three of four new observe tests failed before the change. Every ask and block now names its gate (protects, freeze, install, tree, rounds). With `JIG_GATES=observe` (all gates) or `observe:<gates>`, `runHook` appends the decision to `.git/jig/observe.jsonl` and prints nothing. Context-only output is unchanged. The new rules gate (REVIEW.md, CLAUDE.md, `.claude/`, `.github/workflows/`) only logs, in any repo, until the owner decides from the log. `evals/dogfood-hooks.mjs` moves to S6, where it is used.
- 2026-11-25 20:08: jig verify: C10 pass; R5 pass
- 2026-11-25: S5 diff review: ready, 4 minor findings, all applied. The rules gate now matches CLAUDE.md, REVIEW.md and `.claude/` at any depth, as Claude Code reads them. An edit that writes `JIG_GATES` or `JIG_HOOKS_OFF` into a rule file now asks. It has no gate name, so observe mode can't silence it. Before, such an edit could switch every gate off and only be logged. A test now checks that a rule-file edit keeps its scope warning, and `evals/dogfood-hooks.mjs` is added to S6's Touch.
- 2026-11-25 20:10: jig verify: C10 pass; R5 pass
- 2026-11-25: S5 follow-up from a background security review of `c6d9cca`. A new test reproduced three bypasses of the switches ask: an Edit that assembled `JIG_GATES` from existing text, a `_` escape in JSON, and a `.CLAUDE/` path on a case-insensitive filesystem. The ask now compares the switch names in the whole file before and after the edit, decoding JSON first. Rule paths are compared in lower case. An Edit to a rule file that can't be simulated asks. A Bash edit can still set a switch, as it can bypass every edit hook.
- 2026-11-25: Second security follow-up on the switches ask (review of `82bd492`). A new test reproduced three more gaps: changing an existing `JIG_GATES` value, a YAML `\x5f` escape, and a lower-case `jig_hooks_off`. Any edit that changes a rule file now asks when the decoded result mentions a switch in any case, or `JIG` followed by an escape. One dogfood run hung idle with no child process and was killed. The rerun finished in about 20 s with the same result, and I don't know the cause.
- 2026-11-25: observe-mode dogfood 2.1.0 on a `git clone --local` of work-monorepo (5aff46ac), using `evals/dogfood-hooks.mjs` with no API spend. In 12 scripted sessions the gates logged all 10 expected entries, with 0 unexpected and 0 missed. Expected: freeze x2 (loosened check, plan marked shipped), protects, tree, rounds x3, install, rules x2. Silent as expected: a read-only session in a dirty tree, an in-scope edit then verify, a commit after verify, adding a check and a protected path, a lockfile install, and an out-of-scope edit. One false positive in an earlier run came from the driver reusing session ids across runs, so ids are now unique per run. Caveat: both rules entries were legitimate edits, so an enforcing rules gate would have asked on 2 of 2. Hook timing (fresh node process hashing the tree): work-monorepo clone 136 ms p50 and 141 ms max, jig 43 ms p50. `jig doctor` there found the known D5 secret-scanner gap and nothing new. `jig lint docs/plan` gave 0 errors and 6 J21 warnings, the same as the last dogfood. No new proposal for the owner.
- 2026-11-25 20:18: jig verify S6: C11 pass; C12 pass; R6 pass; C24 pass
- 2026-11-25: Third security review of the switches ask suggested more escape forms (YAML and others). No change, because only `.claude/settings*.json` can set a hook's environment, and that is JSON, which the hook decodes with `JSON.parse` before matching. Escapes in workflow YAML or CLAUDE.md can't reach the hook's env, and Bash can bypass every edit hook anyway.
- 2026-11-25: All 18 checks for 2.1.0 pass together (C1 to C12, C24, R2 to R6). The release PR is next. S6 closes when CI is green.
- 2026-11-25: S6 done. PR #4 (verification-loops-2.1.0) is open, and CI passed Test 20, 22 and 24 and Secret scan. The owner merges and creates the v2.1.0 release, and publish.yml publishes it. 2.2.0 (S7 to S11) starts from main after the merge, so the two PRs don't stack.
- 2026-11-25 21:10: jig verify S7: C13 pass; C14 pass; C15 pass; R7 pass
- 2026-11-25: S7 done. Three new D7 tests failed first. D7 is ok when a verify skill, an e2e runner (in any package.json up to two levels down) or an e2e script exists. It's a gap for an app (UI or server framework dependencies) with none of these, and a note for a CLI or library. Decided from the two runs: work-monorepo is ok (`@playwright/test`, script `e2e`), and jig gets the note. `review` was rejected for the library case because the existing "well-harnessed repo: no gaps" test counts `review` as an item to look at. `e2e` and `differential` are check kinds. fundamentals.md gains a Testing section with the four property shapes and the differential rules. The plan skill and plan-mode reviewer ask for one `e2e` check per user-visible slice. `skills/plan/SKILL.md` was added to Touch for that line.
- 2026-11-25 21:11: jig verify S8: C16 pass; C17 pass; R8 pass
- 2026-11-25: S8 done. jig-reviewer now runs in rounds. After round 1 it reviews only the diff since the last reviewed commit, reports whether earlier findings were fixed without repeating them, names the class of a bug with every location, and returns `rethink` after round 3 if Important findings are still open. Severities are now Important, Nit and Pre-existing, and build step 4 says who acts on each. The reviewer and task eval graders match finding topics by regex, and none of them parse severities or the verdict (grep shows no use), so they didn't need changing. C17 confirms no old severity names are left.
- 2026-11-25 21:12: jig verify S9: C18 pass; R9 pass
- 2026-11-25: S9 done. In diff mode the reviewer reads REVIEW.md with `git show <Baseline>:REVIEW.md` and applies only the `When: · Check: · Source:` entries whose trigger matches the diff. The guard skill proposes entries only when the failure happened twice, shows in a diff, and survived an attempt to disprove it. The owner commits REVIEW.md, and the list is pruned whenever an entry is added. The guard skill also tells new gates to start in observe mode, and mechanisms.md gains the checklist row. These are text checks only. No model run tests whether the reviewer follows them.
- 2026-11-25 21:14: jig verify S7: C13 pass; C14 pass; C15 pass; R7 pass
- 2026-11-25: S7 diff review: fix first, 8 findings, all reproduced by new tests and fixed. D7 now runs for repos with no root package.json (Python, Go) and walks four levels, so deep workspace e2e packages count. Only runtime `dependencies` of a package without `bin` make it an app, so react in dev or peer deps, or in `examples/`, no longer gives a gap. Supertest and pactum count as HTTP-level runners. Scripts count only by an e2e or integration name or a real runner command, so `rm -rf playwright-report` is no longer e2e. The npm `maestro` package is dropped in favour of a `.maestro/` directory. Runner config files count. The verify skill is found with one readdir. work-monorepo still gives ok, and jig still gives the note.
- 2026-11-25: S10 in progress. Cases now live in `evals/reviewer/cases/`: `notes` (tuning, the original 5 seeded defects, now with a fixed plan for rounds-to-pass), `invoices` (held out, 5 defects, graders frozen before any review of it was read) and `clean-flag` (a clean control, where an Important finding is a false positive). Grading moved to `evals/reviewer/grade.mjs` with 5 unit tests. There are three arms: plain review, the fresh jig-reviewer subagent, and a same-session self-review. The self-review arm writes a plan it was handed rather than one it composed, which the report will label. Dry runs, all on the fresh arm on invoices, each spent $0.30 for 3 reviews ($0.10 each). The first crashed on an empty round-3 commit and lost its output to `tail`. The second and third ran; the third gave recall 0.8, and one miss looks like a grader regex ("didn't ask for" next to PDF), which stays frozen and will be noted. Rounds went fix first, fix first, rethink, because my "fixed" invoices plan still had real gaps that the reviewer named correctly. Fixing it from that review would tune on the test set, so rounds-to-pass moved to the tuning case. The reviewer tracked earlier findings without repeating them and returned rethink after round 3, as S8 specifies. Full-run estimate: 3 arms × 3 cases × 3 runs, plus rounds, about $3.
- 2026-11-25: S10 closed with an exception. The owner declined the full eval run (about $3). The eval code, cases and graders are in and tested (C19), but C20 fails, because REPORT.md has no results. I didn't write a "not run" section there: C20 only greps for "false positives" and "rounds-to-pass", so that text would make it pass with no results behind it. The Outcome's Done-when therefore isn't met, and the plan stays `building` until `node evals/reviewer/run.mjs` runs and REPORT.md reports its numbers.
- 2026-11-25: observe-mode dogfood 2.2.0 on a fresh `git clone --local` of work-monorepo (ccf9fa52). In 12 scripted sessions the gates logged all 10 expected entries, with 0 unexpected and 0 missed. The hooks didn't change in 2.2.0, so this is a re-check. Hook timing: 137 ms p50, 154 ms max. D7 is ok on work-monorepo (`@playwright/test`, script `e2e`, `apps/e2e/playwright.config.mts`) and a note on jig. Doctor's only gap there is `core.hooksPath` unset, which comes from the clone having no local git config. `jig lint docs/plan` gave 6 J21 warnings, unchanged. No new proposal for the owner.
- 2026-11-25 21:26: jig verify S11: C21 pass; C22 pass; C23 pass; R11 pass; C25 pass
- 2026-11-25: All plan checks: 33 of 35 pass. C20 fails because the reviewer eval hasn't run (see S10). C11 fails because it pins `version = 2.1.0`, which was true for the 2.1.0 release and can't hold after the 2.2.0 bump. That is a flaw in how I wrote the check, and the plan review didn't catch it. The check is frozen, so the proposed change waits for the owner: test `grep -q "^## 2.1.0" CHANGELOG.md` and the lint only, and drop the version pin.
