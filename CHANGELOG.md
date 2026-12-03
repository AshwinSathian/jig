# Changelog

## 2.8.1 (2026-12-04)

- **`jig run` reads a review that fences its whole record.** 2.8.0 required the JIG-REVIEW block to end the reply, so a closing code fence after it lost the verdict and the run exited 1.
- **A review can't hide a change from jig run.** The check that a review session changed nothing now also compares the git index, so restaging a file the build left half-staged is caught, and sessions can no longer write `.git/info/exclude`, which hides files from git. The stop names what changed.
- **The publish job tests what CI tests.** 2.8.0's first publish lacked the sandbox's tools and published nothing (fixed before 2.8.0 shipped). `test/workflows.test.mjs` now fails when publish.yml skips a setup step CI runs, tests on another Node version or checks out at another depth. It found one more: publish checked out shallow, and now fetches full history like CI.

## 2.8.0 (2026-12-04)

Away mode: jig keeps working when nobody is there to answer. Over 30 days of my own sessions, jig caused 366 of 597 permission prompts, and 365 were approved. The [plan](docs/plans/away-mode/PLAN.md) has the decisions and the review rounds behind each change.

- **No asks when nobody can answer.** In auto, dontAsk and bypassPermissions modes, or with `JIG_AWAY=1`, every jig ask becomes a deny that tells the agent to log `Deferred: <question>; <assumption>` and carry on, or `Blocked:` for a one-way door. After 3 denials in a row or 10 in a session, the deny says to stop. A CI workflow edit gets a note to defer instead. Default and acceptEdits modes still ask.
- **Decided installs pass in auto mode.** An install reaches the auto-mode classifier only when a committed decision with `Decided:` lists the package in a new `Packages:` field (`Packages: \`ms@2.1.3\``, `pypi:requests==2.32.3`) and the command names no other source; any other install is denied. The classifier alone let a made-up package and an unpinned `npx` through in our spike. In default mode, a leading `cd` into the repo now judges `npx tsc` and the like from that directory, so a tool already installed there no longer asks.
- **`jig run`** builds an approved plan unattended on a local `jig/<slug>` branch, one `claude -p` session per slice, capped by default at $10 in all and 5 build sessions, plus its review sessions. Each session runs in Claude Code's sandbox with generated settings: package registries only, no MCP, and no writes to the checks, protected tests, jig's records, git config and hooks, `.claude/` or package-manager config. jig runs the checks itself in a throwaway worktree, writes the evidence, and stops on a changed check, protected test, ref or record, a `Blocked:` line, a stuck check, a session with no commit, the denial breaker or a cap. A run that ships ends with one review of the branch, and exits 0 only on `ready`; a slice with tamper signals is reviewed at once. Every run writes `.git/jig/runs/<time>.md` and notifies you (`JIG_NOTIFY`). It needs macOS, or Linux with bubblewrap and socat.
- **The skills know when nobody can answer.** build, plan and review each have a "When nobody can answer" section; the plan skill leaves an unattended plan at draft. jig-reviewer gains a `gamed-check` class: inputs special-cased to the test, comparison overloads, environment sniffing, weakened fixtures and replaced runners.
- **The commit gate is gone.** It only ever observed, and its logs held 298 would-be asks and none it made. `JIG_GATES=enforce:commit` no longer does anything, and `jig doctor` D9 says so, along with any other `JIG_GATES` value jig doesn't read.
- **`jig doctor` D8** reports a missing release-age cooldown (`min-release-age` for npm 11.10+, `minimumReleaseAge` for pnpm), which stops a package published in the last day from installing.
- **Evals.** `evals/prompt-audit.mjs` counts the prompts each tool caused, from your transcripts. `evals/sandbox-live.mjs` shows the OS sandbox alone stops `sed -i` and a script writing a protected test (about $0.01). `evals/away-live.mjs` runs a real two-slice `jig run`: in 11 runs on Sonnet 5.5 a build session cost $0.12 to $0.23, the end-of-run review $0.13 to $0.51 and a whole run $0.39 to $0.75 (`evals/results/away-live-2026-12-04.json`).

## 2.7.1 (2026-11-30)

Docs and metadata only; no behaviour changes.

- **npm gets the corrected README.** The always-on cost is about 660 tokens a session, as `claude plugin details jig` measures it on 2.7.x, not 470. The Limits section says which one-way doors a hook catches and that the 2.5.0 review eval hasn't run. `JIG_GATES` takes one form at a time. `references/plan-format.md` documents J20 and J25.
- **One description everywhere.** package.json, plugin.json and marketplace.json now match the GitHub repo: the hooks *ask* before test edits and installs, where the old text said they *stop* them. A test keeps the three in step. package.json gains `keywords` for npm search.
- **A new social preview** in the icon's colours. Its source is `docs/assets/social-preview.svg`, and every terminal line in it is checked against the README's generated run, so it can't show output jig doesn't print.

## 2.7.0 (2026-11-30)

- **Heredoc bodies are always read.** The install gate no longer skips the body of a heredoc read by `git commit`, `gh`, `tee` or a `cat` inside `$(...)`. A command made only of allowlisted words, such as a lone `cat <<EOF`, still doesn't ask. 2.6.0 to 2.6.3 each patched that skip, and each security review found another way past it. So a commit message that names an install (`git commit -m "$(cat <<'EOF' ... npm i x ...)"`) now asks. Across 31 local repos that's 36 of 4,887 agent-written commits. `git commit -F <file>` avoids it.
- **Runners ask in their own words.** `npx`, `bunx`, `pnpx`, `uvx`, `npm exec`/`x`, `pnpm`/`yarn dlx`, `bun x`, `pipx run`, `uv tool run` and `create`/`init` still ask. The reason now says the package is fetched and run without being added to the repo, and whether it names an exact version. It no longer calls the fetch a new dependency. A version counts as pinned only for a plain registry name with an exact `x.y.z` and no flag other than `-y` or `-q` before it. `npm init vite` names `create-vite`. A permission allow rule doesn't silence a hook's ask; the README's troubleshooting list gives the options.
- **More DOM sinks route a diff to security review:** `outerHTML =`, `insertAdjacentHTML(`, `document.write(`/`writeln(`, `setHTMLUnsafe(`, `.srcdoc =`, string-argument `setTimeout`/`setInterval`, `postMessage(..., '*')` and `addEventListener('message'`.
- **The plan skill's gate step says a request isn't approval.** Asking for a schema change doesn't approve its one-way door, and a small repo doesn't make the door smaller. In the rerun eval jig had written the migration anyway in 2 of 3 runs. The wording was tuned on that task, so its 3 of 3 is reported apart from the table.
- **Web front end planning guidance.** `references/fundamentals.md` covers the browser-support target, polyfills and UI libraries as one-way doors, a real-browser `e2e` check, and `perf` thresholds. It loads on demand, so the always-on context doesn't grow. A web eval task found no measurable change: every run, with or without jig, used native `confirm()`.
- **Eval graders proven able to fail.** `test/eval-calibration.test.mjs` runs every task grader, with no model calls, against the untouched fixture, a known-good answer and known-bad answers. It found three graders that missed new files. Those tasks were rerun with the fixed graders. The README now reports jig 22/24 (was 24/24), none 18/24, superpowers 18/24 and plan mode 11/24, at +45% cost. REPORT adds an opportunity column.
- **A plugin icon** at `.claude-plugin/icon.png`.

## 2.6.3 (2026-11-30)

- **A command with a backslash-newline skips no heredoc body.** In 2.6.2, `bash <\` + newline + `<A; cat <<B` split the first opener so the count missed it.

## 2.6.2 (2026-11-30)

- **A command with more than one `<<` skips no heredoc body,** however the openers are spelled. In 2.6.1, `bash<<A; cat <<B` (no space before the first `<<`) still gave bash's body to cat's skip.

## 2.6.1 (2026-11-30)

- **Heredoc bodies are skipped less.** When one line of a command opens two heredocs, even in different segments (`bash <<A; cat <<B`), the shell queues the bodies, so jig skips none of them. In 2.6.0 the body bash ran could be skipped as cat's. A cat or tee body is also skipped only when it goes to stdout or `/dev/null`, since a body written to a file can be run later in the same command. `cargo install --git=URL` reports the URL.

## 2.6.0 (2026-11-30)

Fixes from a pre-announcement review: what a first-time user hits, and claims the data didn't back.

- **The install gate asks on installs, not on text.**
  - A command made only of allowlisted words (`grep`, `rg`, `echo`, `cat`, `head`, `tail`, `wc`, `ls`, and `git` commit/log/grep/show/diff/status with allowlisted flags), with no command substitution, no longer asks. So `grep -rn "pip install" .` and `git commit -m "...npm i..."` go through. A pipe into a shell, `xargs`, `$(...)` or any other word keeps the scan.
  - `npx <name>` and `bunx <name>` don't ask when npm's local prefix has `node_modules/.bin/<name>`, the command doesn't change directory, and no flag comes first. `npx --no-install`, `pnpm exec` and `yarn exec` never ask.
  - A tool's subcommand is read first, so `npm test -- -t x foo` and `npm run build -- --filter add` don't ask, while `npm --prefix test i x` still does.
  - A lone `&` and `|&` now split commands.
  - `uvx` and `pipx run` are PyPI. `brew`, `conda`/`mamba`, `deno add`/`install` and `dotnet add package` ask.
  - Reported names drop stray quotes and parens, and an empty name is never reported. An unquoted variable name (`npm i $PKG`) now asks too, as the quoted one did. Without an active plan, the ask doesn't point at the plan's Decisions.
  - `npm init <x>`, `npm create`, `yarn create`, `pnpm create` and `bun create` ask: they fetch and run `create-<x>`. A quoted `"<<EOF"` no longer opens a heredoc, `$((1<<2))` is a shift, every line of a quoted multi-line payload is read, and a heredoc body is skipped only when `cat`, `tee`, `git commit` or `gh pr`/`issue` reads it: a body fed to a shell or interpreter is read. A command too long to judge, or one the parser can't handle, asks.
- **Brief plans get verified.** `jig verify` runs a brief slice's backticked `Checks:` commands as `S1.1`, `S1.2` and so on. The Stop hook and commit gate hold brief plans to them, and they're frozen like checks.json: an Edit that changes or drops one asks, so does creating a checks.json beside the plan, and verify names a loosened one in the Log. A brief slice with no backticked commands isn't held by Stop.
- **The Stop hook names what changed:** up to five uncommitted paths, staged or not.
- **The first five minutes.**
  - `jig new` followed by `jig lint` passes at every tier.
  - J25 flags template placeholders: a warning in a draft, an error once approved. A placeholder in checks.json counts too, and `jig verify` never sends one to the shell.
  - `jig status` lists drafts.
  - Unknown flags and a `--title` with no value are usage errors. `-v` prints the version.
  - `review`, `observe` and `doctor` say when there's no git repo.
  - "1 file", not "1 files".
- **plugin.json declares no network hosts.**
- **Evidence restated.** The README task table is a new four-arm run with three runs per cell: jig 24/24, none 18/24, superpowers 18/24, plan mode 12/24, at +39% cost. The old 8/8 came from a jig-only rerun. Also corrected:
  - the AgentTime citation (one model, requested runtimes)
  - the reviewer's one-way-door result (hand-graded, against the regrade)
  - CVE-2026-40068 (a worktree bug, not a settings.json one)
  - re-run costs
  - design.md's M2 outcome and trigger count
  - SECURITY.md's list of what runs where
  - the comparison section
- Private project names in plan files and notes are replaced.

## 2.5.0 (2026-11-26)

jig:review gets an adversarial layer, and it learns from how its findings turned out. None of the new layers has been measured on a model yet: the review eval is built and its cases are proven, but no paid run has happened.

- **Red team.** The new `jig-redteam` agent writes failing tests in a throwaway worktree at the change's head. jig:review re-runs only its new test files, in clean head and base worktrees, and counts a repro only when it fails on head and passes on base, or when the code under test doesn't exist on base. One attempt per review, and it asks before running on someone else's PR. The agent's limits (test and repro files only, no network, no `.env*`) are prompt-only, as README Limits says.
- **Tamper signals.** `jig review` lists removed or edited assertions, changed test lines that hold a comment or string delimiter, added skip/only/todo, `exit(0)` in tests, and `|| true` or `continue-on-error` in CI. It also flags edits to checks.json, `.jig.json`, REVIEW.md or protected files, binary tests, and one check failing twice on one tree, each with file:line. It points at the builder's transcript only when that session built the change, and the blind pass never sees it. A signal can raise suspicion, never clear a finding. They're line patterns and can be evaded (README Limits).
- **Learning from outcomes.** `jig review --outcome <review id> missed --file <path> --note "<what>"` records a defect a review let through. `jig review --propose` turns outcomes, reverts and `fix:` commits after a `ready` review into Suppress and REVIEW.md proposals, and writes nothing. Only style and upkeep classes can be suppressed, and only from REVIEW.md at the plan's Baseline or the merge-base.
- **Review eval.** `evals/reviewer` gains 8 diff cases, each proven by a hidden test (`node evals/reviewer/run.mjs --check`, no API calls), six arms from a plain review to the full skill, and a grader that counts "Unknown" apart. Run it with `--diff --dry` first. The trigger eval gains collision cases and a `jig+competing` arm.
- **No review nudge at SessionStart.** It was to ship only if the collision trigger eval showed it helps, and that eval hasn't run.

## 2.4.6 (2026-11-26)

Every install that names a package asks again, including one the repo already declares. 2.4.3 to 2.4.5 let a declared name through without an ask, and every security review of that skip found a way past it: shell expansion inside the command, globs, redirects onto repo files, config in ignored or parent directories, npm's builtin npmrc. The ask costs a click per install. Getting it wrong lets in a package nobody chose.

- **The declared-install skip is gone,** along with the registry-config fingerprint it needed. Lockfile installs (`npm ci`, bare `npm install`, `pip install -r`) still don't ask.
- **Installer spellings that never asked now do:** words between the tool and its verb (`npm -g i`, `npm --registry=... i`, `yarn global add`, `pnpm --global add`, `pip --isolated install`), npm's aliases (`in`, `isntall` and the rest), `pip3.14`, `bun a`, `composer global require`, `uv tool install`, and runners that fetch a package (`npx`, `pnpx`, `bunx`, `uvx`, `npm exec`, `pnpm dlx`). A runner asks for its first argument, so `npx tsc` asks too.

## 2.4.5 (2026-11-26)

The declared-install skip now works from an allowlist. 2.4.3 and 2.4.4 tried to list the shell features that could redirect an install, and each security review found one the list missed (`then export`, `read`, `printf -v`, a quoted `cd`).

- **An install of a declared name skips the ask only when every other segment is a plain `cd ./<path>` or `cd /<path>` inside the repo or an output filter (`tail`, `head`, `grep` with plain arguments), and nothing comes before the installer in its own segment.** Anything else asks, including `npm i lodash && npm test`. That costs an occasional ask, which is the cheaper failure.
- **The config fingerprint covers more places:** `$XDG_CONFIG_HOME` pip, uv and pnpm config, pnpm's macOS rc, `/etc` pip, uv and npm config, `$VIRTUAL_ENV/pip.conf`, `uv.toml` in every directory above the repo, `~/.config` even when `$XDG_CONFIG_HOME` points elsewhere, any config file an environment variable names (`PIP_CONFIG_FILE`, `NPM_CONFIG_USERCONFIG` and the like; a relative one asks), and the hook's own registry environment variables.
- **`cd -`, a bare `cd web` and a set `CDPATH` ask,** since each can send `cd` outside the directory it names (a CDPATH set in the shell profile is invisible to the hook). Write `cd ./web`.

## 2.4.4 (2026-11-26)

Closes four gaps that a security review found in 2.4.3's declared-install skip. In each case 2.4.3 stayed quiet where 2.4.2 asked.

- **Shell state is checked anywhere in a segment.** 2.4.3 looked only at a segment's start, so `if true; then export HOME=/tmp/x; fi; npm i lodash` stayed quiet. A variable set, `export`, `source`, `eval`, `sudo` or `popd` anywhere in a non-install segment now asks.
- **Each install is judged in its own directory.** `cd` targets are followed per segment, resolved through symlinks and kept inside the repo; a subshell around a `cd`, or a target that doesn't exist, asks.
- **User-level registry config counts.** `~/.npmrc`, `~/.yarnrc*`, `~/.bunfig.toml`, pip and uv user config and node's global npmrc are fingerprinted when the session starts, and a change asks. Sessions started before 2.4.4 have no fingerprint, so they ask.
- **A cwd outside the repo declares nothing.**

## 2.4.3 (2026-11-26)

In auto mode every hook ask becomes a prompt, so jig asks only when there is a decision to make.

- **Installing a package the repo already declares doesn't ask.** The name must be in the nearest package.json (any of the four dependency fields), requirements*.txt or pyproject.toml as of the commit the session started from. The working copy and commits made during the session don't count, because the agent can change those without asking. It still asks for aliases (`x@npm:y`), URLs, git refs and paths, for any flag outside a short list that can't change the source (`-D`, `-E`, `-w`, `-U` and the like), for env assignments, when the command mentions a registry, index or config, when the command sets a variable or leaves the repo with `cd`, and when a registry config, lockfile or manifest has changed since the session started (committed or not) or a registry config is gitignored. Sessions that started before 2.4.3 have no start commit recorded, so they ask as before.
- **`jig observe`** summarises `.git/jig/observe.jsonl`: counts by gate and decision, the date range, and the top reasons. Use it to decide whether `commit` should enforce.
- Protected files, the checks freeze, rule files and gate switches ask as before.

## 2.4.2 (2026-11-26)

Closes four gaps that 2.4.1's fixes opened in the install and protects gates. All four were found by a security review of the 2.4.1 commit.

- **Quoted text is read again.** 2.4.1 ignored quoted phrases, so `bash -c "npm i x"` stopped asking. A commit message that mentions an install asks again, which is the safer of the two costs.
- **A flag's value is skipped only for that tool's own flags:** npm `-w`, pnpm `--filter`, and so on. In 2.4.1, `npm i -F x` hid `x`.
- **Continuation lines are joined before parsing.** In 2.4.1, `npm i \` followed by a package on the next line hid the package.
- **Editing checks.json while it's invalid asks again.** There's no trustworthy baseline to compare that edit against. Other files still ask only if they're protected.

## 2.4.1 (2026-11-26)

Fewer prompts in auto mode. A hook "ask" always becomes a prompt there, and most of jig's asks in recent sessions were for nothing.

- **The install check no longer reads redirections or flag values as packages.** `npm install 2>&1 | tail -3` asked to add `2>&1`, and `npm i -w apps/web astro` asked about `apps/web`. Segments are now split quote-aware, quoted text with spaces in it is ignored, and `2>&1`, `> file`, `$VAR` and the values of `-w`, `--workspace`, `--filter`, `-C`, `--dir` and `--cwd` are skipped.
- **An invalid checks.json no longer asks before every edit.** When the problem is in another field (a bad `kind`), the `protects` lists are still readable, so only protected files ask. When jig really can't read `protects`, it still fails closed.
- package.json's description now includes review.

## 2.4.0 (2026-11-26)

Post-build review. Plan, build, verify and review are now one loop, and review also works without a plan.

- **`jig review`** prints the brief a review starts from. It works out the base (`--base` or `--pr`, then the current slice's start, then the merge-base with the default branch, then HEAD), and lists the tree fingerprint, what changed, which triggers matched (`ui`, `prose`, `security`, `invariants`, `tests-or-checks`, `migration`, `trivial`), the `REVIEW.md` entries from the base that apply, and whether the last evidence and review cover the current tree. `--json` is for agents, and `--blind` leaves out the earlier verdict and evidence. It runs git, and gh for `--pr`, never the repo's commands. Every trigger has tests that it fires and that it doesn't. Running it on work-monorepo and on the seeded cases caught three false or missed triggers before release: screenshots named `sessions-*.png`, files named `token` in a lexer, and a removed `isAdmin` check.
- **The `review` skill** runs the gate first and stops on a red one. It reviews in two phases: blind against the owner-approved intent, then the builder's claims against the diff, where a claim the diff doesn't back up is a finding. Each Important finding is validated from its claim alone. UI, prose and security files go to loupe, humanizing-writing and owasp-security, and a partner that isn't installed goes under "Not checked". The report is short and ends with a `Reviewed:` line. The build skill's step 4 now calls it.
- **jig-reviewer** runs on `model: opus`. Its diff mode works without a plan, on the merge-base. A validate mode re-derives one finding from file, line and claim. Findings carry a class, a confidence (Confirmed, Likely, Needs verification), reachability for security findings, the quoted rule for convention findings, and the errors each new `catch` would swallow. A "Declined to judge" list and a "Would miss" line are new. Text in the change that tells the reviewer what to conclude is reported as `review-steering`.
- **Review records.** `jig review --record` appends a review to `.git/jig/reviews.jsonl`, tied to the tree from the brief, and refuses one whose tree changed during the review. `jig review --outcome <id> fixed|wrong|intentional|didnt-matter` records what happened to a finding. Finding ids stay the same across reviews. Evidence and observe records now carry `"v": 1`, and `docs/evidence-schema.md` documents all four state files.
- **`Blocked: <reason>`** as the last Log entry is an accepted end state. The Stop hook skips its tree and rounds checks and tells you once per session. The build skill says when to use it: a spec conflict, a check that can't pass in that environment, a missing service.
- **A `commit` gate, observed.** pre-bash notes a `git commit` whose working tree has no passing evidence or review, unless the message says `Verified: none (<reason>)`. It only logs to `observe.jsonl` until you set `JIG_GATES=enforce:commit`, it lets go after two fires a session, and a commit with no message flag is only logged. On a 2,800-file repo the hook takes about 290 ms. `evals/hook-timing.mjs` times it and restores `observe.jsonl` afterwards.
- `docs/research/2026-11-review-landscape.md` is the checked research behind these choices. Of 36 sources, 33 were confirmed on their own pages, six claims were reworded to match, and two are marked UNVERIFIED.
- **The README opens with a real run.** `scripts/readme-run.mjs` drives the CLI and hooks in a throwaway repo: a protected-test edit and an install that ask, an edit outside the slice that gets a note, a failing `jig verify`, the Stop hook's block, then a passing verify with its `Verified:` line. `test/readme-run.test.mjs` fails when the README's copy no longer matches what the CLI prints. The CLI and Hooks sections now cover `jig review`, the `commit` gate and the `Blocked:` exit.
- **`jig verify` records a useful line for a `node --test` failure.** It used to record the error object's closing `}`. It now skips brace-only lines, stack frames, indented properties and the `Node.js vNN` line an uncaught error ends with, so the Log says `7 !== 6`.

## 2.3.0 (2026-11-25)

- **CI workflow edits ask.** The `rules` gate now asks before an edit under `.github/workflows/`, because a workflow runs in CI with the repo's secrets. `JIG_GATES=observe:rules` turns that back into a log entry. Edits to `CLAUDE.md`, `REVIEW.md` and `.claude/` are still only logged, since Claude Code already prompts for `.claude/` writes.
- **The reviewer returns `rethink` in round 3.** The instruction used to say "after round 3", and in the eval it returned `rethink` in only 1 of 3 runs where Important findings were still open. It now says "in round 3", and the build skill matches. No paid run has checked the new wording yet.
- **A live hook smoke test.** `node evals/hooks-live.mjs` drives one real Claude Code session against a scratch repo with jig loaded, and checks that real Edit, Write and Bash calls reach each gate in the shape the hooks parse. Each step is tied to the file it names, and every payload field the hooks read decides an outcome. It passed 11 of 11 for $0.09.
- **Rounds-to-pass is gone from the reviewer eval.** With no fixed standard for "ready", the number measured the builder and the reviewer together. The round loop now reports round behaviour: the verdict sequence, and whether `rethink` came in round 3.
- A workflow path with Windows separators now asks too. So does one under a `protects` entry when only `protects` is observed.
- **Edit hooks see paths the way git does.** A file reached through a symlink of the repo (macOS `/tmp` and `/private/tmp`) was silently ignored by every edit gate. Paths are now resolved before any check.
- `jig lint` no longer raises J24 on `[done]` slices. A finished slice never runs its checks again, so the warning only helped going forward.

## 2.2.0 (2026-11-25)

The rest of the verification review (rows 6 to 10).

- **Run the change, not just its tests.** `e2e` and `differential` are now check kinds. The plan skill and the plan reviewer ask for one check that runs the real app, CLI or service whenever a slice changes something a user sees. `references/fundamentals.md` adds the four property shapes (round-trip, invariant, idempotency, equivalence) and how to write a differential test: normalise the noise, and keep a list of approved differences.
- **Doctor D7** looks for a way to drive the app: a verify skill, an e2e or HTTP test runner, a runner config, `.maestro/`, or an e2e script. It's a gap only for an app, and a note for a CLI or library. A review of the first version found eight false results, and each now has a test.
- **Reviewer rounds.** jig-reviewer takes its earlier findings and the last commit it reviewed, looks only at the new diff, names a bug's whole class instead of one instance, and returns `rethink` after round 3. Severities are now Important, Nit and Pre-existing.
- **REVIEW.md checklist.** In diff mode the reviewer reads `REVIEW.md` from the plan's baseline commit and applies the `When: · Check: · Source:` entries that match. The guard skill proposes an entry only when the problem happened twice, can be seen in a diff, and survived an attempt to disprove it. You commit the file yourself.
- **Observe first.** The guard skill now starts every new gate in observe mode.
- **Reviewer eval with controls.** Separate tuning and held-out cases, a clean control for counting false positives, and plain, fresh and self-review arms. `--dry` prints the cost first, and `--regrade` re-scores saved reviews for free. In the first full run every arm found all 15 held-out defects, and none flagged the clean control. Only the fresh jig-reviewer named an unflagged schema change as a one-way door. Rounds-to-pass needs a builder in the loop, which this eval doesn't have yet. Details are in `evals/results/REPORT.md`.

## 2.1.0 (2026-11-25)

This release closes the five gaps in `docs/research/2026-11-verification-review.md`. Each fix started with a test that reproduced the gap on 2.0.1.

- **A slice can't quietly loosen its own checks.** Once a plan is approved, the edit hook asks before an edit drops a check from `checks.json`, changes its command, expectation, kind, timeout, `fast` flag or slice, or removes a protected path. Adding checks and protected paths doesn't prompt. Edits that get around the hook (Bash, another editor) show up in `jig verify`, which names every loosened check in its output and in the Log line.
- **Evidence is tied to the files it checked.** `jig verify` records `HEAD` and a fingerprint of the working tree, and the Stop hook compares trees rather than edit timestamps. A session that changes code only through `sed`, a codegen script or `git apply` now has to verify before it finishes. A session that only reads a repo that was already dirty doesn't get blocked. Committing after verifying keeps the evidence current. The fingerprint never runs `git add`, so a repo's clean filters can't run from a hook. On a 2,800-file monorepo the hook's tree hash takes about 135 ms.
- **Three rounds, then you.** The Stop hook counts failing verify runs per check. Each new failure blocks once, and on the third in a row it tells the agent to stop, say what it tried, and leave the decision to you. 2.0 blocked once per session and let every later failure through.
- **No flaky-test workarounds in checks.** `jig lint` warns on a check that retries or sleeps (J22) and rejects one that can't fail, such as `npm test || true` or a pipe into `tail` without `pipefail` (J23). J24 warns when a slice lists a check that belongs to another slice, since `jig verify` won't run it there.
- **Every slice commit says how it was verified.** `jig verify --record` prints a `Verified:` line, and the build skill puts it, or `Verified: none (<reason>)`, in each slice commit. `git log --grep 'Verified: none'` finds the rest.
- **Observe mode.** `JIG_GATES=observe` or `observe:<gate>,...` makes gates log to `.git/jig/observe.jsonl` instead of asking or blocking. A new `rules` gate logs edits to `CLAUDE.md`, `REVIEW.md`, `.claude/` and `.github/workflows/` without asking yet. An edit to those files that mentions `JIG_GATES` or `JIG_HOOKS_OFF` always asks.
- Evidence written by 2.0 has no tree fingerprint. The first stop after upgrading asks for one fresh `jig verify`.

## 2.0.1 (2026-11-25)

- First release published from GitHub Actions with npm trusted publishing and provenance.
- README: npm and release badges, installing the CLI on its own with `npx jig-plan`, updating it, and what to do when superpowers also triggers.
- SECURITY: how releases are published and how to check provenance with `npm audit signatures`.

## 2.0.0 (2026-11-25)

We rebuilt the single-file `plan-engineering` skill (1.0, July 2026) as the jig plugin. Our reasons are in `docs/research/2026-11-adversarial-review.md`.

- Plans are sized by what has to be checked and what can't be undone, with no time estimates. Tier 0 is a five-line plan in chat.
- Each plan has a short human layer you approve and an agent layer. The Log is append-only.
- `checks.json` holds executable acceptance checks. `protects` marks tests the agent may not edit without asking.
- Skills: `plan`, `build`, `guard`. Agent: `jig-reviewer`.
- Hooks: a SessionStart nudge and plan status, a protected-test and scope guard on edits, an install guard on Bash, and a Stop hook that asks for verify evidence.
- CLI: `jig new`, `lint` (rules J01 to J20), `status`, `verify --record`, `doctor` (D1 to D6).
- Evals: task, trigger and reviewer evals with isolated arms. See `evals/results/REPORT.md`.
- From running jig on a large Nx monorepo before release:
  - Plans follow the repo's own folder (`docs/plan/` as well as `docs/plans/`, or `plansDir` in `.jig.json`). Before, plans in `docs/plan/` were invisible to status, hooks and verify.
  - The Stop hook no longer counts a `jig verify` that ran no checks as evidence, and asks for plain `jig verify --record` when a slice has no fast checks.
  - A new lint warning (J21) flags acceptance checks that run a whole suite with no filter, since those pass before the feature exists.
  - Doctor names the repo's package manager and its `verify` or `check` script. It says when lint presets hide rules, finds secret files up to four levels deep, matches deny rules as globs, and reports `.githooks/` with no `core.hooksPath`. It doesn't claim CI runs, and `jig doctor --ack` quiets the agent-config review until the files change.
