# Pre-announcement fixes

Status: shipped · Tier: full · Baseline: 48db787 · Updated: 2026-11-30
Now: shipped as 2.6.0 and 2.6.1; hand-off items with the owner.

## Outcome
A stranger who installs jig 2.6.0 from the announcement gets no false install asks on ordinary commands, a `jig new` plan that lints, and a Stop gate that covers brief plans. Every number and citation in the README matches the raw data or source. No private organisation's name is in the tree or in the rewritten history.
Done when:
- `npm test` passes, including the new acceptance tests (C1, C2, C3)
- the claims checks pass (C4, C5)
- `git log --all -p` and the tree mention neither private name (C6)

## Decisions
- Skip install detection for a command only when every segment's command word is on an inert allowlist (`grep`, `rg` without `--pre`/`--hostname-bin`, `git` commit/log/grep/show/diff/status without `-c`, `-O` or `--ext-diff`, `echo`, `printf`, `cat`, `head`, `tail`, `wc`, `ls`) and the command has no `$(`, backtick, `<(` or `>(`. A lone `&` and `|&` now split segments. Reason: quoted install text in a grep or commit message is the main false ask. Allowlists held up where denylists were bypassed four releases running. Rejected: ignoring quoted text again, which 2.4.1 tried and 2.4.2 reverted (`bash -c "npm i x"`).
- `npx <name>` and `bunx <name>` don't ask when `node_modules/.bin/<name>` exists as a file or symlink under npm's local prefix (the nearest directory with a package.json or node_modules), the name has no version or scope suffix, and no flag comes before it. `npx --no-install`/`--no`, `pnpm exec` and `yarn exec` never ask. Reason: those run a local binary and fetch nothing. Rejected: reading package.json, which the agent can edit.
- A tool's subcommand is its first word that isn't a flag or a known flag's value. When that word is a non-install subcommand (`run`, `test`, `start`, `why`, `ls`, `view`, `audit`...), the segment installs nothing. An unknown flag before it keeps the old scan. Reason: `npm test -- -t x foo` read `x` as a runner, and a scan of every word let `npm --prefix test i x` through.
- `uvx` and `pipx run` count as PyPI. Add `brew`, `conda`/`mamba`, `deno add`/`deno install`, `dotnet add package`. Names drop stray quotes and parens, and an empty name is never reported. Reason: wrong labels and silent installs found in the trial.
- `jig verify` runs a brief plan's backticked `Checks:` commands when there's no checks.json, as checks `S1.1`, `S1.2`, and the Stop hook and commit gate cover those plans. Those commands get the checks.json freeze: an Edit that changes or drops one asks, and verify names a loosened one in the Log. Reason: the README's opening promise didn't hold at the brief tier. The commands come from the repo, like checks.json, and only `jig verify` runs them, never a hook.
- The Stop hook keeps blocking on any change since the last verify, docs included, and its message names up to five changed files. Reason: a README can be under test (jig's own is). Rejected: skipping `*.md`.
- Template placeholders (`<...>`) in a plan past `draft`, or in a checks.json command, are a lint error (J25). J11 ignores placeholder paths. `jig verify` refuses to run a placeholder command. Reason: `jig new` then `jig lint` failed on its own template, and the stub command placeholder ran in the shell.
- The README eval table reports the new three-run, four-arm run, whatever it shows. Overhead, citations and hand-graded numbers are restated from the data. Reason: the 8/8 headline came from a jig-only rerun after the nudge was tuned on the failing task.
- [one-way] Rewrite history to replace the two private names, then force-push main and the tags. Reason: the names sit in plan files with stack, ticket IDs and weaknesses. Decided: owner 2026-11-30 (AskUserQuestion)
- [one-way] Publish 2.6.0 to npm through a GitHub release. Reason: the fixes reach announcement readers only through a release. Decided: owner 2026-11-30

## Out of scope
- Purging the old commits from GitHub's PR refs (`refs/pull/*`). Only GitHub Support can do that, and the hand-off says how to ask.
- `npm deprecate jig-plan@0.0.0-stage`: this machine isn't logged in to npm. The hand-off gives the command.
- The listing icon. The plugin directory takes it once, so it's the owner's design call.

## Questions
- None.

## Assumptions
- The first private name is replaced with "a private monorepo" and the second with "a side project", in text and commit messages.
- A three-run, four-arm task eval costs about $10, within what the owner approved.
- The Stop-hook change and the npx skip don't change the eval's jig arm, which runs no npx.

## Slices

### S1: Install asks only on installs [done]
Goal: the inert allowlist, local runners, subcommand stop, PyPI runners, new installers and clean names, as decided.
Touch: `cli/lib/hooks.mjs`, `test/prelaunch-install.accept.test.mjs (new)`, `test/installs-ask.test.mjs`
Checks: C1
- Risk: the allowlist lets an install through via a shell feature it doesn't see. Detect: C1 includes `echo "npm i x" | sh`, `grep x $(npm i y)`, `git -c alias.x='!npm i y' x`, `rg --pre`. Fallback: drop the word from the allowlist.

### S2: Brief plans verify, and Stop says what changed [done]
Goal: verify runs a brief slice's backticked commands; the Stop hook covers those plans and names changed files.
Touch: `cli/lib/verify.mjs`, `cli/lib/hooks.mjs`, `cli/lib/git.mjs`, `cli/jig.mjs`, `test/prelaunch-brief.accept.test.mjs (new)`
Checks: C2
- Risk: a backticked command in Checks is a path or prose, not a command. Detect: C2 runs a plan with a mixed line. Fallback: run only the slice in progress and print each command before it runs.

### S3: The first five minutes [done]
Goal: J25 and the placeholder rules, drafts in `jig status`, unknown flags and `-v`, `--title` without a value, a not-a-git-repo message, "1 file".
Touch: `cli/lib/lint.mjs`, `cli/lib/scaffold.mjs`, `cli/lib/status.mjs`, `cli/lib/verify.mjs`, `cli/lib/review.mjs`, `cli/lib/observe.mjs`, `cli/lib/doctor.mjs`, `cli/jig.mjs`, `references/plan-format.md`, `test/prelaunch-cli.accept.test.mjs (new)`, `test/lint.test.mjs`
Checks: C3

### S4: A like-for-like task eval [done]
Goal: one run of all four arms, three runs each, on the S1 to S3 working tree, with its JSON in evals/results. REPORT says which code it ran: the S1 to S3 tree before the review's hook fixes, which no task exercises.
Touch: `evals/results/`
Checks: C4
- Risk: an arm errors or the budget runs out mid-run. Detect: C4 counts 24 results per arm. Fallback: rerun the missing arm only, and say so in REPORT.

### S5: Claims match the data [done]
Goal: README, REPORT, design.md, SECURITY.md, references and CHANGELOG restate every number, citation and comparison from the review; the CLI table is complete; plugin.json declares no network hosts. C5 computes the README eval table from the S4 JSON and compares.
Touch: `README.md`, `evals/results/`, `docs/design.md`, `SECURITY.md`, `references/security.md`, `references/sizing.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `scripts/readme-run.mjs`, `.claude-plugin/`, `package.json`, `cli/jig.mjs`, `test/prelaunch-claims.accept.test.mjs (new)`
Checks: C5

### S6: Scrub, rewrite and release [done]
Goal: names gone from tree, history, release notes and PR text; Baseline lines remapped to the new SHAs from filter-repo's commit-map; 2.6.0 tagged and published. Rewrite only after S1 to S5 are reviewed and merged.
Touch: `docs/`, `CHANGELOG.md`
Checks: C6
- Risk: the force-push is refused or the release workflow fails. Detect: `gh run list` and the push output. Fallback: hand the owner the exact commands.

## Log
- 2026-11-30: Plan started at 48db787.
- 2026-11-30: Owner chose a full history rewrite and a paid four-arm rerun (AskUserQuestion).
- 2026-11-30: Plan review (jig-reviewer, fresh context): fix first, 9 findings, all taken. `&` and `|&` didn't split segments, so `echo hi & npm i x` passed as inert; `git grep -O`, `rg --hostname-bin` start programs; the subcommand scan stopped at flag values (`npm --prefix test i x`); brief Checks had no freeze; release notes and PR text still held a name; the rewrite orphans Baseline SHAs; C4 counted killed runs; localBin walked past npm's local prefix and accepted directories; C5 must compute, not grep. Each is now a C1/C2 case or a slice goal.
- 2026-11-30: Approved by agent under the owner's instruction to plan, review and ship; the two one-way doors were decided by the owner. S1 to S3 built before approval; their acceptance tests were written first and failed first on 48db787.
- 2026-11-30 10:30: jig verify: C1 pass; C2 pass; C3 pass
- 2026-11-30 10:57: jig verify: C1 pass; C2 pass; C3 pass; C4 pass; C5 pass
- 2026-11-30: Commit security review (security-guidance plugin) found four more ways past the install gate in S1's code: a non-install first npm hid a later one in a quoted payload; git's abbreviated, grouped and quoted options reached `-O`; the local-bin skip trusted subshells, `env -C` and nested shells. Fixed with per-occurrence tool checks, a git flag allowlist on de-quoted tokens, `$'` failing closed, and an allowlist of first words for the local-bin skip. Each case is in C1.
- 2026-11-30: S4 done. 96 runs; 44 in the first file never reached the model ($0.00, one turn, the last four tasks) and were rerun for every arm at -j 3. Head to head: jig 24/24, none 18/24, superpowers 18/24, plan mode 12/24; jig +39% cost, +1.9 turns. $6.91 counted.
- 2026-11-30: S5 done. README table and overhead come from the S4 files (C5 recomputes them). The icon was dropped from S5: the plugin directory takes it once, so it's the owner's call. plugin.json declares `network.hosts: []`.
- 2026-11-30: Second commit security review: brace, variable and glob expansion in a git or rg segment could still produce `-O...`. Such segments now fail closed (any `$`, or unquoted `{}*?[]~`). PR and release text on GitHub scrubbed: PRs #4, #5, #15 and release v2.4.0 edited.
- 2026-11-30 11:11: jig verify: C1 pass
- 2026-11-30 11:13: jig verify: C1 pass
- 2026-11-30 11:13: jig verify: C1 pass
- 2026-11-30 11:19: jig verify: C1 pass; C2 pass; C3 pass; C4 pass; C5 pass
- 2026-11-30: Third and fourth commit security reviews: an escaped quote, then any character outside a short list, could still change what git or rg ran. git and rg segments now pass as inert only from a character allowlist (`[\w\s.,:/@%+=-]` outside simple quotes; `$`, backslash, backtick fail). The memory note on allowlists now says to allowlist at every level.
- 2026-11-30: Diff review (jig-reviewer, 48db787..608230d): fix first, 7 findings, all taken. A new checks.json beside a brief plan replaced its frozen commands silently (now asks; verify compares with the committed PLAN.md). Stop blocked a brief slice with no commands for good (now not held). `npm i "$PKG"` stopped asking (variables now ask). `--no` skipped fetching for pnpm, yarn and bun (npm only now). The README said the stop-ask tasks were regex-graded only (they have a git diff grade too). Stop's list missed staged files. Pre-existing: a quoted `<<EOF` swallowed the next line, a quoted multi-line payload was read to its first line, and `npm init`/`create` never asked; all three fixed. Each is a C1 or C2 case.
- 2026-11-30 11:23: jig verify: C1 pass; C2 pass
- 2026-11-30: Diff review round 2: fix first, 6 findings, all taken. Joining a segment's lines made Claude Code's own `git commit -m "$(cat <<'EOF' ...)"` ask whenever the message mentioned an install; lines are now judged one by one, and a heredoc body is skipped only for an allowlisted reader (cat, tee, git commit, gh pr/issue), so `bash <<EOF` bodies are read (pre-existing gap). `--yes` after `--no` fetches; `$((1<<2))` isn't a heredoc; `--cache`, `-t`, `--path` take values. Commit security review: unbounded recursion on operators could time the hook out (fails open); capped by depth, length and installer-word count, and preBash asks if the parser throws.
- 2026-11-30 11:39: jig verify: C1 pass; C2 pass; C3 pass; C5 pass
- 2026-11-30: PR #17 merged (CI green on Node 20, 22, 24). Force-push of the rewrite refused by main's branch protection; owner chose to lift it briefly. Before that, a commit security review of 5fe8895: the heredoc reader allowlist accepted any prefix (`bash -c "$(cat <<EOF...)"`, `cat <<EOF | sh`), the delimiter could run into the next word, and cargo `--git` hid its URL. The `<<` owner must now be exactly cat, tee or a `-F -` git commit or gh, nothing may follow it on the line, a `$(cat <<` counts only inside git commit or gh, and `--git` is reported.
- 2026-11-30: History rewritten with git filter-repo (text and messages), force-pushed main and all tags with main's protection lifted and then restored (identical settings checked by diff); merged branches deleted; backup bundle of the old history kept in the session scratchpad. Baselines and commit references in plans and CHANGELOG remapped from filter-repo's commit-map (70 references). Commit security review of 23e3969: heredoc bodies written to a file, two openers on a line and `cargo --git=URL` fixed.
- 2026-11-30: v2.6.0 released (GitHub release; publish workflow). A commit security review then found `bash <<A; cat <<B` handed bash's body to cat's skip: the per-line opener count missed `<<A;`. Any raw line with two `<<` now disables body skipping for the command. Shipped as 2.6.1.

