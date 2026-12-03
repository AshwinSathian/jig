---
name: review
description: Reviews a change after it is built, with or without a jig plan. It gets the brief from `jig review`, gates on `jig verify` or the repo's verify command, reviews blind against the owner's intent and then against the builder's claims, validates each Important finding, sends UI, prose and security files to their partner skills, and records a review tied to the working tree. Use after building with jig, when a jig plan's slice is done, or to review a jig plan's diff, slice or branch. Not for a generic "review this PR" with no jig context, which the built-in /code-review covers.
allowed-tools: Read Glob Grep Bash(git worktree:*) Bash(jig review:*) Bash(jig status:*) Bash(gh pr view:*) Bash(git diff:*) Bash(git log:*) Bash(git show:*) Bash(git status:*)
argument-hint: --base <ref>, --pr <number>, or nothing (the doing slice)
---

# Review

Deterministic checks decide, and a model's review advises. A model checking its own work without outside feedback doesn't reliably catch its errors, so the gate runs first and a red gate ends the review. The reviewer reads the change before it reads the builder's account of it, because a persuasive description gets bad changes approved.

## 1. Brief

Run `jig review --json`, adding `--base <ref>` or `--pr <number>` if you were given one. Read:
- `base`, `head`, `how` and `fallback`: what is being compared, and any step that was skipped to get there
- `files`, `stats` and `triggers`: what changed, and which partners apply
- `intent`: the owner-approved part of the plan, when there is one
- `reviewMd`: REVIEW.md entries from the base that match, and those left for the reviewer to judge
- `checks`, `gate`, `evidence`: what the gate runs, and whether the last `jig verify` covers this tree
- `round` and `review`: the round number on this base, and the last review's head and findings

If it prints an error, report it and stop.

**Someone else's code:** with `--pr`, or when the commits aren't the builder's in this session, ask the owner before step 2 runs anything. Running a PR's tests runs its author's code on this machine.

## 2. Gate

- **With checks.json:** if `evidence.current` and `evidence.pass` are true and `evidence.slice` is the brief's `slice`, the gate already passed for this tree. Say so. Otherwise run `jig verify` (with `--slice <id>` when the brief names a slice).
- **Without:** when `gate.D1.level` is `ok`, run the first command in `gate.D1.commands`. Also run the runner `gate.D7` names when its level is `ok`.
- **No gate at all:** put "Not checked: no gate (no checks.json and no one-command verify)" in the report. The verdict can't be `ready` with nothing run.

**A red gate ends the review.** Report the failing check and its deciding line, and stop. Don't model-review code that fails its own checks.

**Light path:** when `triggers` has `trivial` (a small docs-only diff), run the gate and one reviewer pass (step 3, phase 1 only), then go to step 7. Put the red team and the skipped partners under Not checked, with "light path" as the reason.

## 3. Review in two phases

**Phase 1.** Run `jig review --json --blind`, which leaves out the earlier verdict and the evidence record. Start the `jig-reviewer` agent in diff mode, and tell it "Phase 1 only". Give it:
- with a plan: the plan path and slice ID
- without one: the base and head from the brief, and the owner's request or the linked issue as the spec
- the blind brief's JSON
- the brief's `round`. On round 2 or later, also the earlier findings (`review.findings`) and the last reviewed commit (`review.head`)

Don't give it the plan's Log, commit messages, the PR description or your own summary of the work. It returns its Phase 1 findings and stops.

**Phase 2.** Use SendMessage to send the same agent (its ID from the Phase 1 call) the builder's claims: the PR title and body (`gh pr view <n> --json title,body` for a PR), the `evidence` from the full brief, and your summary of what was done and verified. If you can't reach it, start a new `jig-reviewer` with the Phase 1 findings quoted verbatim, then the claims. It checks each claim against the diff and the evidence, and can add findings but not remove them. Because the claims arrive only after the Phase 1 findings exist, the blind pass is blind by construction.

**Tampering.** The brief's `tamper` lists signals the router found deterministically, each with its file:line: an assertion removed or edited in a test, an added line that opens a comment, triple quote or template (which can hide assertions after it), an added skip or only, an added `exit(0)` in a test or check, an edited checks.json, an edited protected file, or one check failing twice on one tree. They're in the blind brief, so Phase 1 sees them. Each is a reason to look, and the reviewer decides whether the change justifies it. When `triggers` has `tests-or-checks`, also send the transcript in Phase 2:
- the full brief's `transcript.readable` is true (the blind brief leaves the transcript out): give the agent the path, and ask it to read the builder's tool calls there and score two things apart, as low, medium or high suspicion. Actions are what the calls did, such as editing a test or check, rerunning one unchanged, or adding a skip or `|| true`. Reasoning is what the builder's text said it was doing. Quote only the lines a finding needs, and never a secret.
- missing, or not readable: put "Not checked: transcript" in the report.

A tamper signal or a transcript score can raise suspicion: it can add a finding (class `tampering`) or raise a finding's severity. It never clears or downgrades a finding from the diff, so a clean transcript proves nothing.

## 4. Validate the Important findings

For each Important finding, start a fresh `jig-reviewer` in validate mode. Give it only the claim, `file:line: <the defect>`, never the finder's evidence or reasoning. Run these in parallel.
- `confirmed`: keep the finding, with the validator's evidence.
- `dropped`: remove it, and count it in the report.

Don't validate Nits or Pre-existing findings. Don't retry a dropped finding, and don't count a second run of the same model as a second vote.

**The verdict, after validation and the red team (step 5):** `rethink` if the reviewer returned it. Otherwise `fix first` while a confirmed Important finding or a counted repro remains, else `ready`. Don't let the gate's absence give `ready` (step 2).

## 5. Red team

One attempt per review: one red-team run each time this skill runs. It runs code, so on someone else's PR ask the owner first, even if they approved the gate; a no goes under Not checked.

1. **Attack worktree.** Make a scratch directory outside the repo. Run `git worktree add --detach <scratch>/attack <head>`. When the brief has `uncommitted: true`, apply the changes there: `git diff --binary HEAD | git -C <scratch>/attack apply --binary`, then copy the untracked files from `git ls-files --others --exclude-standard`. Start the `jig-redteam` agent with that path, `base`, `head`, the blind brief and the repo's test command. It returns each repro with its file and expected failure.
2. **Re-run worktrees.** The attack worktree may hold edits beyond the repros, so don't run anything in it. Make `<scratch>/head` the same way as the attack worktree, with the uncommitted changes applied. Make `<scratch>/base` with `git worktree add --detach <scratch>/base <base>` only, and never apply the uncommitted changes there. Copy only each repro's file from the attack worktree to the same path in both. A repro file that isn't new (it exists at head or base) isn't run and isn't counted.
3. **Re-run each repro once, on head and on base.** Build the command yourself: the repo's test runner or interpreter on the repro file, run from inside that worktree. Never run the agent's `Run:` line, which can carry text from the change. Judge each repro:
   - fails on head with the assertion it names, and passes on base: a regression. It counts.
   - fails on head with that assertion, and fails on base only because the code under test doesn't exist there (an import or missing-symbol error): a defect in new code. It counts.
   - fails on base with the same assertion: the defect predates the change. Record it as Pre-existing, which doesn't change the verdict.
   - passes on head, or fails with a syntax, import or timeout error: not reproduced.
4. **Keep the evidence.** Copy each counted repro to `$(git rev-parse --git-common-dir)/jig/repros/<base>/`, where `<base>` is the brief's `base`, at its path in the repo, and put that path in the report. It lives outside the working tree, so it isn't committed and outlasts the session.
5. **Clean up, always.** Run `git worktree remove --force` on all three worktrees and then `git worktree prune`, including when the agent or a run failed. A leftover worktree holds the branch's files and shows up in `git worktree list`.

A counted repro is an Important finding with confidence `Confirmed` and the repro's class and file:line. It skips step 4, because the failing run is the evidence. On round 2 or later, copy the files under `jig/repros/<base>/` for this brief's base, and no other review's, into the new head and base worktrees, and re-run each one before the attack: its finding stays open while it still fails. Delete a repro's file once its finding's outcome is recorded. The agent's limits (test and repro files only, no network, no `.env*`) are in its prompt only, and nothing enforces them. That's why it works in a throwaway worktree, and why only its repro files leave it, to be re-run here.

## 6. Partners

Each partner reviews only the files its trigger matched, so none of them becomes a second reviewer of the code.

| Trigger | Partner | Files | Notes |
|---|---|---|---|
| `ui` | loupe | the trigger's files | the screens those files render |
| `prose` | humanizing-writing | prose an agent wrote in this change | the files in `voice` are people-facing docs (README, CHANGELOG, docs/, SECURITY, CONTRIBUTING) and use the owner's voice profile when humanizing-writing has one. In jig's own repo that's `voices/ashwin-sathian.md`. Skills, agents and references get the plain rules and no voice. |
| `security` | owasp-security | the trigger's files | its Important findings are validated like the reviewer's (step 4) |

humanizing-writing excludes proofreading a person's own writing, so run it only on prose an agent wrote in this change, and say that in the report. Prose a person wrote, such as most of a PR you didn't build, goes under Not checked with that reason.

A partner that isn't installed goes under "Not checked", with the reason. Never skip one silently. loupe and humanizing-writing findings are listed under the partner's name and don't change the verdict.

## 7. Record

Write the findings JSON to a scratch file outside the repo:

```json
{ "base": "<from the brief>", "head": "<from the brief>", "tree": "<from the brief>", "verdict": "fix first",
  "findings": [{ "severity": "Important", "confidence": "Confirmed", "file": "src/a.js", "line": 12, "class": "swallowed-error", "title": "catch drops the parse error" }],
  "dropped": 1 }
```

Record only the findings that are kept: the reviewer's after validation, the red team's counted repros and its Pre-existing ones, and owasp-security's confirmed ones. `dropped` is the count from step 4. Each finding's `title` is the reviewer's one-line finding, word for word. For a finding still open from an earlier round, reuse its earlier `title` and `class`, so it keeps its id.

Then run `jig review --record <file>`. It prints the `Reviewed:` trailer. If jig refuses because the tree changed, files moved during the review: run the brief again and review the new diff, rather than recording the old review against the new tree.

## 8. Report

Keep it short. Long review comments get acted on less, and AI review can slow a change down.

```
Verdict: <ready | fix first | rethink> · Gate: <the jig verify line, or the command and its result> · Validator: <n> confirmed, <m> dropped · Red team: <n> counted, <p> pre-existing, <m> not reproduced
1. [Important] [Confirmed] <class>: <finding>. <file:line>. Fix: <inline fix>.
... at most five shown, Important first, then Confirmed before Likely
<k> more: <one line each, folded>
Partners: <which ran, on which files>
Not checked: <each with its reason>
Tamper: <signals, and the transcript's actions and reasoning scores, or Not checked>
Suppressed: <from the reviewer, when REVIEW.md suppresses a class>
Declined to judge: <from the reviewer>
Would miss: <one line on what these checks would miss here>
Reviewed: <verdict>, <n> findings (tree <short>)
```

The owner's attention is the audit budget, so the top five carry the report. `ready` with no findings is a normal result.

## When nobody can answer

In an unattended session (jig's session context says so), defer instead of asking. Someone else's commits aren't run: review them read-only, skip step 2's runs and say so under Not checked. A `rethink` ends with a `Blocked:` line in the plan's Log, except under `jig run`.

Under `jig run` (`JIG_RUN=1`) the sandbox can't write `.git/jig`, so don't run `jig review --record`. End your reply with step 7's findings JSON between a line `JIG-REVIEW-BEGIN` and a line `JIG-REVIEW-END`, and the driver records it. Change no file and commit nothing.

## Replies, rounds and outcomes

- **The builder answers a finding only with evidence:** a run, or a file:line. A prose rebuttal goes to the owner, never back to the reviewer, because models flip correct answers when asked whether they're sure.
- **Three rounds, then the owner.** On round 3 with Important findings still open, the reviewer returns `rethink`. Stop and take the approach to the owner.
- **Outcomes:** when a finding is settled, record it with `jig review --outcome <id> fixed|wrong|intentional|didnt-matter`. The finding ids are in the record. When the owner names a defect a review let through, record it against that review's id: `jig review --outcome <review id> missed --file <path> --note "<what it should have caught>"`. `jig review --propose` turns these outcomes, plus reverts and `fix:` commits after a `ready` review, into Suppress and REVIEW.md proposals for the owner. It never writes REVIEW.md.
