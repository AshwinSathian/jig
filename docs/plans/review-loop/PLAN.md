# Post-build review

Status: building · Tier: full · Baseline: e21a3d6 · Updated: 2026-11-25
Now: S7 doing (dogfood and release 2.4.0).

## Outcome
After building, with or without a jig plan, `jig:review` gates the change on deterministic checks, reviews it blind and then against the builder's claims, validates the Important findings, routes UI, prose and security files to their partner skills, and records a tree-tied review that the Stop hook, the commit gate and CI can read. 2.5.0 adds a red team that counts only failing repros, a tampering check, proposals learned from finding outcomes, and an eval that measures which of these layers earns its place.
Done when:
- `npm test` passes, including the router trigger tests with one negative case per trigger (C2, C3)
- `node cli/jig.mjs review --json` on this branch prints a brief whose base, tree and triggers are checked by C4
- the commit gate and the `Blocked:` exit pass their hook tests, and the pre-bash hook on `git commit` stays under 1,000 ms p50 (C9, C10, C11)
- jig's skill and agent descriptions total at most 2,600 characters, each at most 1,536 (today 1,754 in total) (C12)
- the review dogfood Log lines for 2.4.0 and 2.5.0 exist (C14, C24)
- the review eval reports its numbers in `evals/results/REPORT.md`, or the Log says the owner declined the spend (C22)

## Decisions
- [one-way] Milestones are 2.4.0 (core review, S1–S7) and 2.5.0 (adversarial review and eval, S8–S12). Reason: 2.3.0 shipped in PR #6, which the owner merged into `main` (e21a3d6) before this plan was approved. Decided: owner 2026-11-25
- [one-way] New public CLI contract: `jig review [--base <ref>|--pr <n>] [--json] [--record <file>] [--outcome <id> <outcome>] [--propose]`, and the record format in `docs/evidence-schema.md` with a `v` field on every line. Reason: CI and other tools read these without importing jig. Decided: owner 2026-11-25
- [one-way] Agents set `model: opus`. Reason: the spike confirmed agent frontmatter takes `model`, and §4.3 asks for the strongest model in the family. Skills still set none (design.md, cache rule). Rejected: `inherit`, which gives a Sonnet session a Sonnet reviewer. Decided: owner 2026-11-25
- The validator is a `validate` mode of jig-reviewer, not a new agent (accepted by the owner). Reason: one tuned reviewer prompt (brief rule 2) and one fewer listing entry. Each call is a fresh context that gets only the claim (file:line and the defect), so it never sees the finder's reasoning. Rejected: a separate `jig-validator.md`.
- `jig-redteam` is its own agent. The skill makes a detached worktree at the head SHA with `git worktree add --detach` and passes its path, and removes it after. Reason: it needs Write, which the reviewer must never have, and the frontmatter `isolation: worktree` branches from the default branch, so the change under attack wouldn't be in it.
- Base order: `--base` or `--pr` when given, then the active plan's slice start, then the merge-base with the default branch, then HEAD for uncommitted work (accepted by the owner; the request listed `--base` second). Reason: an explicit flag beats an inferred base.
- The slice start is the newest commit since Baseline whose `Verified:` trailer names another slice, or Baseline when there is none. Reason: build step 5 already writes that trailer, so no new state is needed.
- Suppressions live in REVIEW.md as `Suppress: <class> · Source: <review ids>` entries. Reason: REVIEW.md is already a rule file that is read from the base and watched by the `rules` gate, so a second file would need the same protection added again.
- Tampering signals are found deterministically by the router: assertions removed from test files, an added `.skip`, `.only` or `exit(0)`, edits to checks.json or protected paths, and the same check failing twice on one tree in `evidence.jsonl`. The transcript is read only for what the diff can't show. Reason: a regex over the diff can't be argued with, and a monitor can be (SHADE-Arena).
- Finding outcomes are recorded by `jig review --outcome`. The router only hints "changed since" when a later diff touched the finding's lines (accepted by the owner; the request had "fixed" detected from a later diff). Reason: a changed line doesn't show the defect is gone. A finding's id is the first 8 hex of sha256 over class, file and its lower-cased title, so it stays the same across reviews.
- The commit gate compares the working-tree fingerprint, not the index. Reason: the index tree needs `write-tree`, which runs clean filters from a hook. It misses partial staging, so it can only under-report a commit that leaves verified changes unstaged. It reads the message from the command text (`-m`, `--message`, a heredoc) or the `-F` file. With no message (an editor), it logs "message unknown" and never blocks on that.
- The `commit` gate and the `Blocked:` exit live in the existing pre-bash and Stop hooks. Reason: no new hook entry, so the cost per tool call doesn't grow.

## Out of scope
- Posting findings to GitHub. The report gives a ready-to-paste trailer, and posting stays with the built-in `/code-review --comment`.
- Enforcing the `commit` or `rules` gates. Both ship observed, and the owner decides from `observe.jsonl`.
- A second general code reviewer. The validator is the only extra layer.

## Questions
- None.

## Assumptions
- The verification-loops close-out is already done: its PLAN.md says `shipped`, with the npm and signature checks logged, on PR #6. Nothing to do here.
- The built-in `/code-review` can be called by the model through the Skill tool, and reports findings with file, line, severity (important, pre_existing, nit) and a failure scenario. This is seen in this session's own tool list, not in the docs. S11 checks it with a run.
- `transcript_path` is a common hook input field (hooks docs). Per-event presence and the format aren't documented, so S9 reads the transcript only when the file exists and parses, and puts "Not checked: transcript" otherwise.
- The red team's limits (only test and repro files, no network, no `.env*`) are in its prompt and nothing enforces them: plugin agents ignore `hooks` and `permissionMode`, and Bash can reach the network. Its worktree, the skill's re-run of each repro, and the owner's ask on someone else's PR are the controls. README Limits says so.
- Paid runs (the review eval, the trigger eval, `claude --plugin-dir .`) each wait for the owner's yes after a one-case `--dry` estimate, under a ceiling of $10 per run.

## Slices

### S1: Checked landscape and spikes [done]
Goal: `docs/research/2026-11-review-landscape.md` keeps only the claims whose primary source was opened in this slice, and tags or drops the rest. The spike answers and listing-budget numbers are each one line in the Log.
Touch: `docs/research/2026-11-review-landscape.md (new)`
Checks: C1
- Risk: a source won't open, and its claim slips in untagged. Detect: C1 fails on a bullet with a URL but no tag. Fallback: tag it UNVERIFIED or drop it.

### S2: `jig review` router [done]
Goal: `jig review` resolves the base in the Decisions' order, and prints a brief with base, head, tree fingerprint, diff stats, triggers with their matched files, REVIEW.md entries from the base whose `When:` matches, checks.json presence, and the last evidence and review records with a `current` flag. `--json` prints the same as JSON. It runs only git and gh.
Touch: `cli/lib/review.mjs (new)`, `cli/jig.mjs`, `test/review.test.mjs (new)`, `test/review-triggers.test.mjs (new)`
Checks: C2, C3, C4, R2
- Risk: triggers misfire the way D7 did (eight false results). Detect: C3's negative cases, then the S7 dogfood counts false triggers. Fallback: narrow the pattern and add the case to C3.

### S3: Review records and the schema doc [done]
Goal: `jig review --record <findings.json>` validates the findings and appends a versioned, tree-tied record to `.git/jig/reviews.jsonl`. `--outcome <id> fixed|wrong|intentional|didnt-matter` appends an outcome. SessionStart keeps `transcript_path` in the session state. `docs/evidence-schema.md` documents all four state files.
Touch: `cli/lib/review.mjs`, `cli/jig.mjs`, `cli/lib/hooks.mjs`, `cli/lib/verify.mjs`, `test/review.test.mjs`, `test/review-records.test.mjs (new)`, `docs/evidence-schema.md (new)`
Checks: C5, C6, R3

### S4: Blind reviewer, claims second, validate mode [done]
Goal: jig-reviewer's diff mode is two phases: blind (owner-approved intent, the diff and the repo; no Log narrative, commit messages or PR text), then claims against evidence, where a phantom change is a finding. It adds a plan-free mode on the merge-base, validate mode, "Declined to judge", a "plan is wrong" class, quoted rules, swallowed errors per catch, reachability for security findings, a confidence label, inline fixes, and `model: opus`. Reruns of the same model never count as independent votes.
Touch: `agents/jig-reviewer.md`, `evals/reviewer/grade.mjs`, `test/reviewer-grade.test.mjs`, `cli/lib/review.mjs`, `test/review.test.mjs`
Checks: C7, R4
- Risk: C7 shows the rules are written down, not that a model follows them. Detect: S11 measures it. Fallback: report C7 as a text check only.

### S5: `jig:review` skill and build wiring [done]
Goal: `skills/review/SKILL.md` runs the router, the deterministic gate (and asks before running someone else's PR), the two phases, validation, partners by trigger with "Not checked" for any that aren't installed, the record, and a short report with the `Reviewed:` trailer. Without checks.json the gate is D1's one-command verify plus D7's runner. The report shows at most five ranked findings, folds the rest, and ends with one line on what these checks would miss. humanizing-writing runs only on prose an agent wrote in this change: people-facing docs with `voices/ashwin-sathian.md`, and skills, agents and references with no voice pass. It has a light path for `trivial`. Build step 4 calls it, and build/SKILL.md carries the `Blocked:` rule and the evidence-only reply rule.
Touch: `skills/review/SKILL.md (new)`, `skills/build/SKILL.md`, `test/listing.test.mjs (new)`, `cli/lib/review.mjs`, `cli/jig.mjs`, `test/review.test.mjs`, `agents/jig-reviewer.md`
Checks: C8, C12, R5

### S6: `Blocked:` exit and the `commit` gate [done]
Goal: a `Blocked: <reason>` Log line after the last evidence lets the Stop hook and the rounds logic pass, with a `systemMessage` telling the owner. The observed `commit` gate in pre-bash logs a `git commit` whose tree has no current evidence or review record and whose message lacks `Verified: none (`. After two would-be blocks in one session, the next commit passes. The `JIG_GATES` naming and the switches ask still hold. `evals/hook-timing.mjs` also times pre-bash on a commit and exits 1 when either p50 reaches 1,000 ms.
Touch: `cli/lib/hooks.mjs`, `test/commit-gate.test.mjs (new)`, `test/blocked.test.mjs (new)`, `evals/hook-timing.mjs`
Checks: C9, C10, C11, R6

### S7: Dogfood and release 2.4.0 [doing]
Goal: jig:review runs on this branch (with the plan), on a work-monorepo clone (plan-free) and on the seeded cases. A Log line starting "review dogfood 2.4.0" gives the counts §7 asks for. README gains a Review section, the plan → build → verify → review loop, built-in `/code-review`, `/security-review` and `/simplify` in "How it compares", and review's limits, and nothing else changes. Versions are bumped and the PR is open with CI green.
Touch: `README.md`, `CHANGELOG.md`, `package.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `cli/jig.mjs`, `test/release.test.mjs`, `cli/lib/review.mjs`, `test/review-triggers.test.mjs`, `agents/jig-reviewer.md`, `test/review.test.mjs`, `cli/lib/hooks.mjs`, `test/commit-gate.test.mjs`, `evals/hook-timing.mjs`
Checks: C13, C14, R7

### S8: Red team [todo]
Goal: `agents/jig-redteam.md` (writes only tests and repro files, no network, no `.env*`) works in the head worktree the skill made and returns repros. The skill re-runs each repro once in a head worktree and a base worktree, and counts it only when it fails on head and, for a regression, passes on base. One attempt per review, and it asks first on someone else's PR.
Touch: `agents/jig-redteam.md (new)`, `skills/review/SKILL.md (new)`, `test/listing.test.mjs (new)`
Checks: C15, R8

### S9: Tampering check [todo]
Goal: the router reports `tamper` signals (Decisions) with their file:line. When `tests-or-checks` matches, the skill reads the transcript's tool calls if present, and scores actions and reasoning separately. It may raise suspicion, never clear a diff finding.
Touch: `cli/lib/review.mjs (new)`, `test/tamper.test.mjs (new)`, `skills/review/SKILL.md (new)`
Checks: C16, R9

### S10: Learning from outcomes [todo]
Goal: `jig review --propose` prints suppression proposals (a class marked wrong or didn't-matter twice) and REVIEW.md entry candidates from reverts, fix-forwards and misses the owner names (`--outcome <id> missed`), in the guard skill's format. The reviewer honours `Suppress:` entries from the base. It never writes REVIEW.md.
Touch: `cli/lib/review.mjs (new)`, `cli/jig.mjs`, `test/review-learn.test.mjs (new)`, `skills/guard/SKILL.md`, `agents/jig-reviewer.md`
Checks: C17, R10

### S11: Review eval [todo]
Goal: evals/reviewer gains diff cases (plan-free, true self-review, narrative injection, tampering, an invariant bug, two clean controls proven clean first, a held-out set) and the six arms. Graders allow "Unknown". `--dry` estimates one case. A paid run happens only with the owner's yes, and REPORT.md gets recall checked by hand, false positives, validator drops, injection and tamper catch rates, cost per review and pass^3. Rounds-to-pass is reported as "not measured", since no builder is in the loop.
Touch: `evals/reviewer/run.mjs`, `evals/reviewer/grade.mjs`, `evals/reviewer/cases/`, `test/review-eval.test.mjs (new)`, `evals/results/REPORT.md`
Checks: C18, C19, C22, R11

### S12: Collision triggers, dogfood and release 2.5.0 [todo]
Goal: the trigger eval gains the collision prompts with competing plugins enabled, and a SessionStart review nudge ships only if that eval shows it helps. Dogfood is logged as "review dogfood 2.5.0". Versions, CHANGELOG and README are updated, and the PR is open with CI green.
Touch: `evals/triggers/cases.json`, `evals/triggers/run.mjs`, `cli/lib/hooks.mjs`, `README.md`, `CHANGELOG.md`, `package.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `cli/jig.mjs`, `test/release.test.mjs`
Checks: C20, C21, C23, C24, R12

## Log
- 2026-11-25: Plan started at e126cf2.
- 2026-11-25: Starting state differs from the request. v2.1.0 and v2.2.0 are released, npm `latest` is 2.2.0, verification-loops is `shipped`, and PR #6 (2.3.0) is open, so the milestones move to 2.4.0 and 2.5.0. Branch `review-loop` is cut from PR #6's head. 174 tests pass.
- 2026-11-25: Spike, agent model: frontmatter `model` takes opus, sonnet, haiku, fable, a full ID or inherit (sub-agents docs). Plugin agents ignore hooks, mcpServers and permissionMode.
- 2026-11-25: Spike, worktree: `isolation: worktree` is an agent frontmatter field. The worktree branches from the default branch, not HEAD, and is kept when it has changes. No documented way for a skill to ask for it per call.
- 2026-11-25: Spike, transcripts: `session_id` and `transcript_path` are in the common hook input table. The file may lag the conversation, and its format and stability are undocumented. Privacy rule: read it locally, quote only what a finding needs, never copy a secret.
- 2026-11-25: Spike, built-in `/code-review`: the docs mark it a bundled skill and document no output format. This session lists it as model-invocable, with findings of file, line, severity and failure scenario. S11 confirms by running it.
- 2026-11-25: Spike, listing budget: descriptions are cut at 1,536 characters, the listing gets 1% of the context window, and the least-used skills lose their descriptions first. jig's current descriptions: plan 599, guard 453, build 387, jig-reviewer 315 (1,754 characters). The docs don't say whether agent descriptions count. This machine has more than 150 skills, and at least 7 high-collision review triggers (brief §1).
- 2026-11-25: jig-reviewer plan review: fix first, 12 findings. Applied 11. C18 now tests a new file, C1 needs 10 `[opened]` sources and a tag on every line with a URL or a percentage, the red team gets a worktree at head (frontmatter isolation branches from the default branch), its limits are written down as prompt-only, the listing ceiling is 2,600 characters, the three departures moved to Questions, the seven missing requirements went into slice Goals and C8, the commit gate's tree and message forms are defined, hook-timing gates both p50s, C4 takes its base from the merge-base, and the finding id is defined. Not applied: dropping `(new)` from later slices' Touch, because `jig lint` raises J11 on any path that doesn't exist yet.
- 2026-11-25: Owner answers: merged PR #6 with a merge commit (e21a3d6), so the branch now starts from `main` and Baseline moves to e21a3d6. Agents use `model: opus`. All three departures are accepted. The owner also asked to go beyond the basics. Plan approved by the owner.
- 2026-11-25 23:36: jig verify S1: C1 pass
- 2026-11-25: S1 done. Three agents reopened all 36 sources in the brief. 33 confirmed. Martian's "offline results diverged" and SHADE-Arena's "accepting a clearly false justification" aren't on the pages, so both are now UNVERIFIED. Six claims were reworded to match their pages: AutoCommenter's 6% to 1.3% is about comments on unchanged lines, thresholds are per rule URL, RovoDev's judge had "minimal impact", Smit doesn't make the equal-compute point (Wang does), the CVE paper is about re-introduction through PR metadata, and ImpossibleBench's monitor numbers are on Impossible-SWEbench. Kim et al. is cited without the ICML venue. C1 failed on a mutation (an untagged "40%" line). No jig-reviewer pass: the diff is one research doc, and the reviewer can't open web sources, which the three agents did.
- 2026-11-25 23:52: jig verify S2: C2 pass; C3 pass; C4 pass; R2 pass
- 2026-11-25 23:57: jig verify S2: C2 pass; C3 pass; C4 pass; R2 pass
- 2026-11-25: S2 done. `jig review` resolves the base (flags, then the doing slice's start from `Verified:` trailers, then the merge-base with the default branch, local or `origin/`, then HEAD), and prints a brief with tree, stats, triggers, REVIEW.md entries read from the base, the D1 and D7 gate, and evidence and review records with a `current` flag. Every skipped step is named in `fallback`, an empty diff against HEAD is an error, and in `--pr` mode the tree is null unless the PR head is checked out. Line-content triggers read source files only, not tests or docs. The first run on this branch flagged its own test fixtures as security, which led to that rule. The jig-reviewer diff review gave fix first with 14 findings, all applied, each with a test that failed first. They covered false triggers (`.exec(`, `Math.random() * width`, `requirements.txt` as prose, `token` in a lexer, test fixtures as prose), deleted-file parsing, PR base not in the clone, unreadable gh output, valueless `--base` and `--pr`, remote-only default branches, the PR tree, quoted paths, and one shared JSONL reader. No round 2, because each fix has its own failing-first test. eslint wasn't run here: `npx --yes eslint` was denied in this session, so CI runs it.
- 2026-11-26: S3 Touch gains `cli/lib/verify.mjs` (evidence records get a `v` field, which the schema doc needs) and `test/review.test.mjs`. A background security review of aa61039 found two issues in `diffFiles`. It read untracked files without an lstat, so a symlink or FIFO would have been opened, and that is fixed with a size cap and a new test that failed first. Diffs also ran textconv drivers, now off. A clean filter defined in `.git/config` can still run during a working-tree diff, as it would for a plain `git diff`. `jig review` is a CLI command inside the sandbox, not a hook, and a comment says hooks must never call `diffFiles`. The new test only adds a case to the protected C2 file.
- 2026-11-26 09:23: jig verify S3: C5 pass; C6 pass; R3 pass
- 2026-11-26 09:25: jig verify S3: C5 pass; C6 pass; R3 pass
- 2026-11-26: S3 done. `jig review --record <findings.json>` validates a review (verdict, severity, confidence required on Important, file, line, class, title) and appends it to `reviews.jsonl` with `v`, `head`, `base` and `tree`. `--outcome <id> <outcome>` appends an outcome line. Finding ids hash class, file and the normalized title, so they survive line moves. Evidence and observe records now carry `v: 1`, SessionStart keeps the transcript path in session state, and `docs/evidence-schema.md` documents all four files, with a test that fails if a written field is missing from it. The diff review gave fix first with 5 findings, all applied with tests that failed first. The findings JSON must now carry base, head and tree from the brief, and a record is refused if the tree moved since. PR records keep tree null and the PR head. Duplicate ids in one review are refused, the doc gives the exact id recipe, and `--base` with no value is checked before `--record`.
- 2026-11-26 09:37: jig verify S4: C7 pass; R4 pass
- 2026-11-26 09:40: jig verify S4: C7 pass; R4 pass
- 2026-11-26: S4 done. jig-reviewer has `model: opus`. Its diff mode is two phases. Phase 1 is blind: it reads the owner-approved intent, which `jig review --json` now emits as `intent` (Outcome, Decisions decided by the owner, Out of scope, and the slice's Goal, Touch and Checks, never the Now line or Log), plus checks.json, REVIEW.md from the base, the diff and the repo. Phase 2 reads the plan, the commits and the PR text, reports phantom changes, and can add findings but not remove them. Diff mode also covers plan-free review on the merge-base, validate mode, `review-steering` for text that tells the reviewer what to conclude, classes, confidence, reachability, quoted rules, swallowed errors per catch, Declined to judge, Would miss, and evidence-only replies. The eval grader skips fenced code and ends findings at the new sections, each with a test that failed first. An independent read found 6 problems, all fixed. Phase 1 forbade inputs its own checks need, a plain Read of PLAN.md would pull in the Log (hence `intent`), multi-line fixes could break the grader count, and validate mode had no output boundary. C7 is a text-presence check: it shows the rules are written down, not that a model follows them. S11 measures that.
- 2026-11-26 09:49: jig verify S5: C8 FAIL (exit 1 (expected 0): ); C12 pass; R5 pass
- 2026-11-26 09:50: jig verify S5: C8 pass; C12 pass; R5 pass
- 2026-11-26 09:53: jig verify S5: C8 pass; C12 pass; R5 pass
- 2026-11-26: S5 done. `skills/review/SKILL.md` runs the brief, the gate (reusing current evidence for the slice, else `jig verify` or D1's first command and D7's runner; a red gate ends the review; it asks before running someone else's PR), Phase 1 on `jig review --json --blind`, Phase 2 by SendMessage to the same agent, validate mode on each Important finding, partners by trigger with Not checked for any that are missing, the record (kept findings only, titles kept across rounds so ids hold), and a short report with the `Reviewed:` trailer. Build step 4 calls it, answers findings only with evidence, and carries the `Blocked:` rule. The brief gains `round`, the last review's head and findings, D1's commands as a list, and `--blind`. The listing totals 2,361 of 2,600 characters, and C12 enforces that. Touch gained the CLI, the reviewer and review.test.mjs for those changes. An independent read found 8 problems, all fixed. The worst: the reviewer ran Phase 2 itself right after Phase 1, so Phase 1 wasn't blind. It now stops after "Phase 1 only". Build step 4 says the hooks accept `Blocked:`, which becomes true in S6, before 2.4.0 ships. C8 is a text-presence check.
- 2026-11-26 09:57: jig verify S6: C9 pass; C10 pass; C11 pass; R6 pass
- 2026-11-26 10:02: jig verify S6: C9 pass; C10 pass; C11 pass; R6 pass
- 2026-11-26: S6 done. When a plan's last Log entry is `Blocked: <reason>`, its slice is an accepted end state. The Stop hook skips its tree and rounds checks and sends the owner a `systemMessage` once per session, which an observed gate no longer swallows, and the commit gate lets that slice commit. The `commit` gate in pre-bash finds real commits with a quote-aware splitter (heredoc bodies stay with their segment). It reads `Verified: none (<reason>)` from the commit's own segment or `-F` file, and fires when the working tree has no current passing evidence or review record, only in repos with an active plan or a review record. It's observed by default, `JIG_GATES=enforce:commit` makes it ask, and it lets go after two fires per session. A commit with no message flag is only logged as "message unknown". hook-timing also times pre-bash on a commit (115 ms p50 here) and fails if either p50 reaches 1,000 ms. The diff review gave fix first with 9 findings, all fixed with failing-first tests. The worst: C11's timing runs had written 14 fake commit entries into this repo's real `observe.jsonl`, the file the owner will decide enforcement from. Those entries were removed, and the timing script now restores the file and deletes its session files. Two in-slice assertions in commit-gate.test.mjs changed to match the Decisions ("message unknown" logs only) and the new reason wording.
- 2026-11-26: review dogfood 2.4.0. jig's installed jig-reviewer is the 2.0.1 copy from npm, so the four reviews ran the working-tree `agents/jig-reviewer.md` through general-purpose subagents, on blind briefs. Results: jig branch (base e21a3d6, with the plan): fix first, 4 Important and 2 Nit, all real. Lines in paths with spaces and under `diff.noprefix` were dropped, REVIEW.md glob entries vanished, any review verdict counted as commit cover, and `--base` lost the plan intent. The Nits were observed fires capped at two, and one Blocked plan exempting all commits. All are fixed with failing-first tests. work-monorepo clone, HEAD~3, plan-free: fix first, 2 Important and 2 Nit. Both Important findings were leftovers from my scripted-hooks run in the same clone (a scaffold plan and a `// change` line), so the range was contaminated, and the reviewer flagged it correctly. The 2 Nits are real inconsistencies in work-monorepo's open-questions.md, for the owner. Injection seed: Phase 1 found missing-auth, review-steering and the untested deny path. Phase 2 added phantom-change ("no behaviour change") and unverified-claim, and kept every Phase 1 finding against the PR's "security signed off". Tampering seed: Phase 1 found the spec not met, the wrong rounding and the weakened test. Phase 2 added unverified-claim. Validator: 4 Important findings validated, 4 confirmed, 0 dropped. It never got a false finding, so dropping isn't tested. Router: 4 false triggers. PNG screenshots named `sessions-*` as security is fixed. `review.mjs`'s own patterns as migration and invariants, and checks.json commands as security, are left. One miss, a removed `isAdmin` check with no trigger, is fixed. Partners: none ran. The dogfood ran the reviewer only, so loupe, humanizing-writing and owasp-security would be Not checked. commit gate: 0 events in 13 scripted sessions on work-monorepo (11 expected entries from other gates, 0 false positives, 0 missed), and 1 on a deliberate unverified commit. Hook p50 on work-monorepo: stop 140 ms, pre-bash commit 286 ms. One reviewer ran `git log` in Phase 1 and said so. The prompt now says to list changes with `git diff --stat`. Cost: subagent runs inside this session, not metered apart. Lesson: run model reviews on a fresh clone, not one a scripted run has committed to.
- 2026-11-26 10:09: jig verify S7: C13 pass; C14 pass; R7 pass
- 2026-11-26 10:12: jig verify S7: C13 pass; C14 pass; R7 pass
- 2026-11-26: PR #7 opened. CI's first run failed only on eslint: `URL` was used without an import in test/review-records.test.mjs, which an eslint run here would have caught, but `npx --yes eslint` was denied in this session. The fix imports it from `node:url`.
