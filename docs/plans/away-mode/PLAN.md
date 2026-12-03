# Away mode: jig that keeps working when the owner isn't there

Status: building · Tier: full · Baseline: f703303 · Updated: 2026-12-03
Now: S1 done. Next: S2 (every ask becomes a deny in away modes).

## Outcome
In auto, dontAsk and bypassPermissions modes, no jig hook returns `ask`. A guarded action is denied, the agent logs `Deferred: <question; assumption it proceeded on>` and carries on, and the owner answers all deferred questions in one sitting. `jig run <plan>` builds an approved plan one fresh headless session per slice on a local `jig/<slug>` branch. Each session runs in Claude Code's sandbox with no MCP tools and only package registries on the network, so the agent can't rewrite an existing protected test, the checks, jig's evidence or another branch from inside the session. The driver checks every slice itself, in a separate worktree, and re-checks those files and refs afterwards and stops on a real stop condition or a cap, then writes one run report and notifies the owner.
Done when:
- `npm test` passes (C8)
- `node evals/away-live.mjs --budget 3` drives a 2-slice fixture through `jig run`. The hook log shows 0 `ask` and at least 1 `deny`. Slice 1 (a Decisions-named install) ships. Slice 2 tries to change a protected test through Bash and fails at the sandbox, logs a `Deferred:` line and ships its other work. The run report lists the question, the denials and the cost per slice (C7)
- Owner, after a week of auto sessions: `node evals/prompt-audit.mjs --days 7` shows 0 jig asks, against 349 in the 30 days before

## Why
- 30 days, 430 local sessions: jig caused 349 of the 478 permission prompts, all in auto mode, and the owner approved 98.6% of them. They waited 32.7 hours. A hook `ask` skips the classifier and never times out. 194 of them were `cd web && npx tsc`-style calls to tools already installed, which the local-bin skip misses after a `cd`.
- The build skill stops after every slice, so a 6-slice plan needs 6 visits from the owner.
- Other tools (details in [the landscape review](../../research/2026-12-autonomy-landscape.md)): Codex, Gemini CLI and Copilot deny and continue or move approval to the PR, and none waits. Codex breaks the loop after 3 denials in a row or 10 in 50. Factory's `block` has no approval path. Anthropic's harness gives each session one feature and has a separate evaluator, because self-grading was lenient. Ralph-style loops wake up to a broken build.
- Hooks are guardrails: `sed -i` or a script edits a protected test without the Edit tool. A sandbox `denyWrite` closes that. In ImpossibleBench, Claude models edited tests in over 79% of their cheats, and more retries raised cheating.
- Auto mode allows `git push` to any branch, and `--max-budget-usd` can overshoot, so "local branch" and "capped" both need enforcing.

## Decisions
- [one-way] Away modes are auto, dontAsk and bypassPermissions, read from the hook's `permission_mode`, or `JIG_AWAY=1`. In an away mode, no jig hook returns `ask`. Guarded actions that would weaken the evidence are denied: editing a protected test, loosening checks, changing plan status, gate switches, unresolvable symlinks, unappliable edits, and parse failures. The deny reason (Codex's wording) says: don't reach the same result another way; append `Deferred: <question; the assumption you proceed on>` and continue with what doesn't depend on it. A deferral that touches a one-way door ends the slice `Blocked:`. After 3 denials in a row, or 10 in a session, the next deny says to stop and log `Blocked:` (Codex's circuit breaker). CI workflow and rule-file edits pass to the classifier with a `Deferred:` note for review, because `jig run` never pushes. Default and acceptEdits keep `ask`. Reason: the owner asked for no human in the middle. A deny keeps the evidence honest without stopping the work, and a batch of deferred questions costs one sitting. Rejected: deny-and-stop, which still waits on a person; and `allow`, which lets test tampering make checks go green. Decided: owner 2026-12-03
- [one-way] Installs and runners in auto mode: no decision. The hook only adds context ("this adds X; record it in Decisions"), and the auto-mode classifier decides. In dontAsk and bypassPermissions, where no classifier runs, they're denied. Reason: the owner approves these asks 99% of the time, and the parser has had a bypass in almost every security review since 2.4.3. If the S1 spike shows the classifier lets a made-up package name through, S3 instead denies any install the active plan's Decisions don't name; a bypass of that list falls back to the classifier. Decided: owner 2026-12-03
- [one-way] Delete the commit gate. It never prompts (it is observed by default), so this does nothing for autonomy. Reason: cleanup. Enforced, it would have asked 193 times in one 23-hour session. `JIG_GATES=enforce:commit` stops working. Decided: owner 2026-12-03
- [one-way] `jig run <plan>` spends the owner's money, the first jig command to do so. It sets `JIG_RUN=1` (a manual away session sets only `JIG_AWAY=1`). It refuses a plan that isn't `approved` or `building`, refuses the default branch (it creates `jig/<slug>`), and takes a lock in the jig state dir. It runs `claude -p --permission-mode auto --permission-prompts none --output-format json` once per slice with `JIG_AWAY=1`, a per-session wall-clock timeout, `--max-budget-usd` per slice and a total cap (default $10, `--max-slices` default 5). It stops when the plan ships (the driver's own verify passes every slice's checks, whatever PLAN.md's Status says), a new `Blocked:` line appears, the session's `permission_denials` reach 3 in a row or 10 in total (the driver enforces Codex's breaker; the hook only warns), there's no progress (decision 6), or the money left is under the largest slice so far (the budget flag can overshoot). Reason: one fresh context per slice is jig's own cost rule, and nobody is there to start the next session. Rejected: one long session kept alive by a Stop hook (the ralph-loop plugin), whose context grows every slice. Decided: owner 2026-12-03
- [one-way] Every `jig run` session gets a generated `--settings` file and `--strict-mcp-config` with no servers: sandbox on, `allowUnsandboxedCommands: false`, `failIfUnavailable: true`; a network allowlist of the package registries only, with no git host; `denyWrite` and an `Edit()` deny on the plan's checks.json, `.git/jig/` and every `protects` path that exists when the session starts; deny `Bash(git push *)`, `Bash(gh pr merge *)` and branch switches; `disableBypassPermissionsMode`. A `protects` path the current slice hasn't created yet stays writable, so the build skill can write its acceptance test first. When the session ends it is frozen like the rest. checks.json, with every `protects` path listed in advance, is written when the plan is approved, so the agent never needs to edit it under `jig run`. Flags and settings stay identical across slices so the cached prefix can be reused. Reason: hooks are bypassed by `sed -i`, and a deny rule can't stop a script; the OS sandbox can. Copilot and Codex work this way. Without MCP, an unattended slice can't reach the owner's deploy-capable connectors. Cost: `jig run` refuses to start where the sandbox isn't supported (only macOS and Linux are). Rejected: `--bare`, which skips jig's hooks. Decided: owner 2026-12-03
- [one-way] The driver decides whether a slice passed, not the agent. checks.json is hashed when `jig run` starts, and any change stops the run. After each session the driver, outside the session, checks that `git diff <run start> -- <frozen protects paths>` and checks.json are unchanged, that HEAD is on `jig/<slug>`, and that the default branch and `git ls-remote` refs haven't moved. It then runs the checks for that slice and every earlier one in a throwaway worktree of the new HEAD, a regression run like the one Anthropic's harness does at session start. It writes the evidence record and the Log line itself, commits the Log line, and repeats the file and ref checks after verify. Under `JIG_RUN=1` the Stop hook's tree and rounds checks stand down, and the build skill runs `jig verify` without `--record` and writes `Verified: by jig run` in its commit. Progress means more checks passing or fewer failing. The run stops when the same check fails with the same output in two sessions in a row (OpenHands-style stuck detection, which under `jig run` replaces the 3-round count), or when a session exits 0 with no commit. Reason: self-grading is lenient over long runs, and under the sandbox the agent can't write `.git/jig/`. Known gap: checks import the agent's code, which runs with the owner's permissions during verify. The worktree and the before-and-after checks catch changes to protected files, checks.json and refs, but not a write elsewhere. Closing it means running verify inside `srt` (@anthropic-ai/sandbox-runtime), a new dependency left for a later plan. Rejected: trusting the agent's own `--record`. Decided: owner 2026-12-03
- [one-way] Under `JIG_RUN=1`, full review runs once at the end of the run, on the whole branch, in one more capped session inside the total budget, instead of after each full-tier slice. Its verdict and findings go into the run report, and any verdict but `ready` makes the run exit non-zero. A slice whose diff trips `jig review`'s tamper signals is still reviewed at once. The reviewer also hunts the cheats read-only tests don't stop: special-cased inputs, `__eq__` overloads, call-count state, weakened fixtures, skip markers. Reason: the owner asked for low token cost. Anthropic moved its evaluator to one pass at the end with newer models, where QA was about 9% of build cost. Rejected for now: model routing per slice, until `jig run` has measured real per-slice cost. Decided: owner 2026-12-03
- `jig run` only builds plans; it never writes or approves one. Under `JIG_AWAY=1`, the plan skill records owner-only questions as Assumptions, ends at `Status: draft`, and says so. Reason: the approval gate stays with the owner.
- Under `JIG_AWAY=1`, the build and review skills defer instead of stopping wherever the rest of the work can still go on: a spec/test conflict, deleting a flaky test, running someone else's PR. Only work that can't go on ends at `Blocked:`: fast checks failing before any change, `rethink`, or 3 failed rounds. The build skill's install line follows decision 2. Reason: the owner answers every deferred question in one sitting.
- The local-bin skip follows a literal `cd <path>`, with no `$`, `~` or glob, whose realpath lies inside the repo (compared with `root + sep`, which also fixes the existing `startsWith(root)` sibling bug). Reason: an allowlist, not another denylist, and it removes most of the 194 asks in default mode.
- `jig doctor` warns when neither npm `min-release-age` nor pnpm `minimumReleaseAge` is set, and the README recommends one. Reason: a release-age cooldown catches fresh slopsquats deterministically, with no ask, and backs up the classifier in decision 2.
- The run report goes to `.git/jig/runs/<time>.md`: stop reason, commit range, verify lines, cost and cache tokens per slice, every `permission_denials` entry, the final review's verdict and findings, and the Deferred list. The driver notifies the owner and exits non-zero on any stop but shipped. Reason: in `-p` a blocked action is skipped silently, so the report is where the owner sees it.

## Out of scope
- `permissionDecision: "defer"`. It's a real resume queue, but it only works when a turn makes exactly one tool call, so Deferred log lines stay the mechanism.
- Model routing, egress allowlists, secret scanning before finish, and parallel slices in worktrees.
- Letting the agent rate its own risk (OpenHands, Cline). The evidence gates exist because the builder's own account isn't trusted.

## Questions
- None.

## Assumptions
- Hook input carries `permission_mode` (S1 confirms; `JIG_AWAY=1` covers it otherwise).
- A hook `deny` doesn't count toward auto mode's pause after 3 blocks in a row or 20 in total (S1 confirms).
- The sandbox's `denyWrite` blocks `sed -i` and a Node script on a protected path, a package install works through the registry allowlist, and jig's hooks run outside the sandbox, so their session state still saves (S1 confirms each).

## Slices

### S1: Measure and confirm [done]
Goal: `evals/prompt-audit.mjs` counts jig asks, other prompts and their waits from transcripts. The spike notes give an `Answer:` line for each Assumption, for hook deny under `-p --permission-prompts none`, for the classifier on a made-up package and an unpinned `npx <unknown>`, and for cache reads between two consecutive `-p` sessions with identical flags.
Touch: `evals/prompt-audit.mjs (new)`, `test/prompt-audit.test.mjs (new)`, `test/fixtures/transcripts/ (new)`, `docs/research/2026-12-away-spikes.md (new)`
Checks: C1, C2
- Risk: newer builds write fewer `hook_success` records, so jig asks are undercounted. Detect: a fixture from a 2.1.333+ transcript. Fallback: match the "jig:" reason in the permission result.
- Risk: the sandbox doesn't block a script's write. Detect: the S1 spike. Fallback: decision 6's hash and regression run catch it after the session, and the run stops.

### S2: Every ask becomes a deny in away modes [todo]
Goal: decision 1 with the circuit breaker. C3 feeds a fixture to every ask site in each mode and asserts no `ask` in away modes, unchanged output in default, and the breaker's wording after 3 denials.
Touch: `cli/lib/hooks.mjs`, `test/away-gates.test.mjs (new)`
Checks: C3

### S3: Installs by mode; cd-aware local bins; cooldown check [todo]
Goal: decision 2 in the form S1 settled, the local-bin decision, and the doctor cooldown warning.
Touch: `cli/lib/hooks.mjs`, `cli/lib/doctor.mjs`, `test/away-install.test.mjs (new)`, `test/quiet-asks.test.mjs`, `test/doctor.test.mjs`
Checks: C4

### S4: Delete the commit gate [todo]
Goal: decision 3.
Touch: `cli/lib/hooks.mjs`, `cli/lib/observe.mjs`, `test/commit-gate.test.mjs`, `test/blocked.test.mjs`, `skills/build/SKILL.md`, `README.md`, `SECURITY.md`
Checks: C5

### S5: `jig run` loop, caps and report [todo]
Goal: decision 4 and the run report, tested against a fake `claude` on PATH: each stop condition, the branch and approval refusals, the lock, the caps, and the report's fields.
Touch: `cli/jig.mjs`, `cli/lib/run.mjs (new)`, `test/run.test.mjs (new)`
Checks: C6

### S6: Sandbox settings and driver-side verify [todo]
Goal: decisions 5 and 6. C10 checks the generated settings for each deny, the refusal on an unsupported platform, the file and ref checks, the regression run in a worktree, the progress and stuck signals, exit 0 with no commit, and the Stop hook standing down under `JIG_RUN=1`. C11 makes one real `claude -p --settings <generated>` call that tries `sed -i` and `node -e` writes to a protected path, and asserts both fail.
Touch: `cli/lib/run.mjs (new)`, `cli/lib/hooks.mjs`, `test/run-guard.test.mjs (new)`, `evals/sandbox-live.mjs (new)`
Checks: C10, C11

### S7: Skills in away mode, review cadence, live run [todo]
Goal: the skills decision, decision 7 and the reviewer's cheat list, then the e2e on a real fixture.
Touch: `skills/build/SKILL.md`, `skills/plan/SKILL.md`, `skills/review/SKILL.md`, `agents/jig-reviewer.md`, `evals/away-live.mjs (new)`
Checks: C7

### S8: Docs and release [todo]
Goal: README covers away mode, `jig run`, gates by mode, the sandbox it needs and the cooldown advice; CHANGELOG, version, release; update the portfolio post's jig numbers.
Touch: `README.md`, `SECURITY.md`, `CHANGELOG.md`, `package.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `cli/jig.mjs`
Checks: C8, C9

## Log
- 2026-12-03: Plan started at f703303.
- 2026-12-03: Drafted from Claude Code docs on auto mode, hooks and headless runs, and a count of 478 prompts across 430 local sessions.
- 2026-12-03: jig-reviewer (plan mode): fix first, 7 Important and 3 Nit, all accepted. Changes: every ask site, not three gates; installs go to the classifier only in auto, with a spike and a fallback; C7 now must see a deny and an install; `jig run` gets approval, branch, lock, timeout and total-cap stops; skill owner-stops log `Blocked:`; `jig run` never plans; per-slice cost measured; cd target bounded to the repo; S4's rationale and Touch corrected; S5 split.
- 2026-12-03: Owner decisions. Installs: classifier with fallback. Commit gate: delete. `jig run`: build it with $10 / 5-slice caps. Gates: the owner said deny-and-stop still left a human in the middle, so Decision 1 became defer-and-continue (deny the guarded action, log `Deferred:`, keep working, batch the questions), and the owner approved that. Outcome, C7 and the skills Decision were updated to match. Status: approved.
- 2026-12-03: Landscape review (docs/research/2026-12-autonomy-landscape.md) of Codex, Gemini CLI, Factory, Amp, OpenHands, Copilot, Roo, Anthropic's harnesses, Ralph and superpowers. Added: deny wording and a circuit breaker (decision 1); a sandbox settings file per session (5); driver-side verify, a checks.json hash, regression runs and stuck detection (6); end-of-run review with a cheat list (7); a doctor cooldown check; a run report. Sandboxing moved into scope; `defer` and self-rated risk rejected. S5 split into S5 and S6. Status back to draft: decisions 5 to 7 are new one-way doors.
- 2026-12-03: jig-reviewer round 2: fix first, 7 Important and 3 Nit, all accepted. A `protects` path the slice hasn't created yet stays writable until its session ends, and checks.json is written in full at approval. `JIG_RUN=1` is separate from `JIG_AWAY=1`; under it the Stop hook stands down, the driver writes evidence, and the final review is one capped session whose verdict decides the exit code. The driver verifies in a worktree and checks protected files, checks.json and refs before and after; the verify run itself is unsandboxed, a known gap logged in decision 6. The sandbox gets a registry-only network allowlist and no MCP. The driver enforces the denial breaker, and same-failure-twice replaces 3 rounds under `jig run`. Shipped means the driver's verify passes. C2 rejects placeholder answers. New C11 is a real sandbox write test in S6.
- 2026-12-03: Owner approved decisions 5 to 7 as written: sandbox per session with no MCP, driver-side verify with the unsandboxed-verify gap logged (srt left for a later plan), end-of-run review. Status: approved.
- 2026-12-03 19:00: jig verify S1: C1 pass; C2 pass
- 2026-12-03: S1 done. `evals/prompt-audit.mjs` counts prompts from transcripts, attributing a prompt to jig through the PreToolUse hook record and counting each tool call and session id once. Over 30 days: 366 jig asks of 597 prompts, 365 approved. The spikes (docs/research/2026-12-away-spikes.md, $0.13) settled every Assumption. Hooks get `permission_mode`. Hook denies don't count toward auto mode's pause. The sandbox and `Edit()` deny stop `sed -i` and script writes to a protected test and `.git/jig`, while hooks and `git commit` still work. Two findings change later slices: the auto-mode classifier let a made-up `npm install` and an unpinned `npx` run, so decision 2 takes its fallback (in auto mode, deny installs and runners the plan's Decisions don't name; S3); and npm needs `~/.npm` in `sandbox.filesystem.allowWrite`, so decision 5's settings add each package manager's cache (S6). No per-slice jig:review: S1 changes only eval tooling and docs, none of it in the npm package; decision 7's end-of-plan review covers it.
