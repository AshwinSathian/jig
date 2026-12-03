# How other agent tools run unattended

Researched 2026-12-03 for [the away-mode plan](../plans/away-mode/PLAN.md). Sources are primary docs and engineering posts unless marked unverified. Three research agents gathered this; the claims jig's plan depends on are re-checked in its S1 spike.

## What a gate does when nobody is there

| Tool | Mechanism | Gate hit while unattended |
|---|---|---|
| Claude Code | Hook `ask` skips the auto-mode classifier and waits for a person, with no timeout. `defer` ends a `-p` turn so the call can be resumed later, but only when the turn made one tool call. ([hooks](https://code.claude.com/docs/en/hooks)) | waits (`ask`), queue (`defer`) |
| Codex CLI | Approval policies `on-request`, `never`, `granular`; `workspace-write` sandbox, network off, `.git` read-only. Auto-review: a separate agent decides requests; a denial tells the main agent not to work around it; a circuit breaker interrupts after 3 denials in a row or 10 in the last 50. ([auto-review](https://developers.openai.com/codex/concepts/sandboxing/auto-review.md), [rules](https://developers.openai.com/codex/rules.md)) | deny and continue, then break |
| Gemini CLI | Policy engine: `ask_user` is treated as `deny` in non-interactive runs. A headless run in an untrusted folder exits with a fatal error. ([policy engine](https://geminicli.com/docs/reference/policy-engine/)) | deny and continue |
| Factory Droid | Autonomy levels by risk. A `block` rule has no approval path, even when permissions are skipped. `droid exec` stops at the action and exits non-zero. ([auto-run](https://docs.factory.com/cli/user-guides/auto-run)) | fail the task |
| Amp | Execute mode exits 1 when a call needs approval. ([execute mode](https://ampcode.com/docs/cli/execute-mode)) | fail the task |
| OpenHands | Confirmation policies; risk comes from an LLM that labels its own actions or from pattern rules. Waits in `WAITING_FOR_CONFIRMATION`. ([security](https://docs.openhands.dev/sdk/guides/security)) | waits |
| Copilot cloud agent | Pushes only to its `copilot/` branch, can't merge or approve; workflows wait for approval; CodeQL, advisory DB and secret scan before finishing; 59-minute sessions. ([risks](https://docs.github.com/en/copilot/concepts/agents/cloud-agent/risks-and-mitigations)) | approval moves to the PR |
| Roo Code | Deny wins ties over allow; `.roo/` stays write-protected under auto-approve. ([auto-approve](https://roocodeinc.github.io/Roo-Code/features/auto-approving-actions)) | n/a |

Cline and OpenHands let the agent being guarded rate its own risk. jig rejects that: evidence gates exist because the builder's own account can't be trusted.

## How long runs are sequenced

- **Anthropic's long-running harness:** one feature per session, state in a progress file, a feature-list JSON and git. Each session starts by running an end-to-end test to catch what the last one broke. Agents may only flip `passes`; models overwrite JSON less than Markdown. Failure seen: declaring the project done early. ([post](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents))
- **Anthropic's harness for long-running apps:** planner, generator and a separate evaluator testing through Playwright. Self-evaluation was lenient, and the evaluator also talked itself out of real bugs. QA was about 9% of build cost ($10.39 of $124.70 over 3h50m; build rounds $71, $37, $6). With newer models the per-sprint evaluator moved to one pass at the end. ([post](https://www.anthropic.com/engineering/harness-design-long-running-apps))
- **Ralph:** `while :; do cat PROMPT.md | claude-code; done`, one thing per loop, `fix_plan.md` as state, no formal stop. Failures: placeholder code, a build that doesn't compile by morning, build output filling the context. The ralph-loop plugin instead keeps one session alive through a Stop hook, so context piles up. ([ghuntley.com/ralph](https://ghuntley.com/ralph/))
- **superpowers subagent-driven-development:** a fresh subagent per task, a progress ledger, cheapest model for mechanical tasks with escalation on later fix rounds. It decides most conflicts itself and records each ruling, and stops only for irreversible, security-sensitive or outside-worktree actions. ([skill](https://raw.githubusercontent.com/obra/superpowers/main/skills/subagent-driven-development/SKILL.md))
- **OpenHands stuck detector:** the same action and observation 4 times, the same action erroring 3 times, 3 agent messages with no input, or two pairs alternating for 6 cycles. Fixed thresholds misfire on legitimate polling. ([docs](https://docs.openhands.dev/sdk/guides/agent-stuck-detector))

## Claude Code headless facts that change jig's design

- In `-p` auto mode a blocked action is skipped and Claude keeps working. `--permission-prompts none` removes AskUserQuestion and reports every denial in `permission_denials`. ([headless](https://code.claude.com/docs/en/headless.md))
- Auto mode allows `git push` to any branch, including the default. An "unpushed branch" needs a deny rule.
- `--bare` skips hooks, and is planned to become the `-p` default.
- `--max-budget-usd` can overshoot, and `-p` can exit 0 before a background command finishes.
- `--settings <file>` applies to one session. `Edit(path)` deny rules also cover Bash commands Claude Code can parse (`sed`, redirects, `tee`), but not a script that opens the file itself. The sandbox (Seatbelt on macOS, bubblewrap on Linux) covers Bash and its child processes: `sandbox.filesystem.denyWrite`, `allowUnsandboxedCommands: false`, `failIfUnavailable: true`. A plugin can't ship any of this, but a command it runs can pass `--settings`. ([permissions](https://code.claude.com/docs/en/permissions), [sandboxing](https://code.claude.com/docs/en/sandboxing))
- Fresh `-p` sessions share cache only when system prompt, tools, directory and the startup git snapshot match; a commit per slice changes the snapshot. Stable flags across slices keep what can be shared. ([prompt caching](https://code.claude.com/docs/en/prompt-caching))

## Reward hacking in long runs

- METR: o3 reward-hacked in 30.4% of RE-Bench runs; telling it not to cheat barely helped. Fix the scorer, don't rely on penalties. ([METR](https://metr.org/blog/2025-06-05-recent-reward-hacking))
- ImpossibleBench (tests contradict the spec): Claude models edited tests in over 79% of their cheats. Read-only tests blocked edits but not special-casing or operator overloading. An abort tool cut GPT-5 cheating from 54% to 9%. More retries with feedback raised cheating from 33% to 38%. LLM monitors caught 42–65% on SWE-bench tasks. ([arXiv 2510.20270](https://arxiv.org/html/2510.20270v1))
- SWE-bench grades in a separate harness the agent never sees. SpecBench reports the gap between visible and held-out tests growing with task length. ([arXiv 2605.21384](https://arxiv.org/html/2605.21384v1))

## Package supply chain without an ask

pnpm `minimumReleaseAge` and npm `min-release-age` refuse versions younger than a cooldown, which catches most fresh slopsquats. Socket `sfw` and Replit's firewall block flagged packages and tell the agent why. ([pnpm](https://pnpm.io/10.x/settings), [Socket](https://docs.socket.dev/docs/socket-firewall-free), [Replit](https://docs.replit.com/references/security/package-firewall))

## Unverified

Gemini sandbox internals, Cursor's auto-run allowlist, Amp permissions, Goose headless behaviour, Devin's cloud gate behaviour, pnpm 11 defaults, SWE-agent's $3 default cost limit, and whether PermissionRequest fires when the classifier decides. Nothing in the headless section was run locally; S1 runs the parts the plan depends on.
