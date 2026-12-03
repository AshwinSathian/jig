# Security

jig runs code, or writes files, in these places:

- **Hooks**, on every session start, file edit, Bash call and stop, as `node cli/jig.mjs hook <name>`. They read the hook's JSON input, the repo's `docs/plans/`, and their own state under `.git/jig/`. While a plan is active they also read every file `git ls-files` lists, tracked and untracked, to fingerprint the working tree. The file contents are hashed and never stored. They run `git` with `core.fsmonitor` and `core.hooksPath` disabled, so a checkout's git config can't start programs, and they never run `git add`, because that would run the repo's clean filters. They never run commands from the repo, never return `allow`, and never make network requests.
- **`jig verify`**, which runs the commands in a plan's `checks.json`, or a brief plan's backticked `Checks:` commands. Those commands come from the repository, so treat them like any script in it. It never runs a template placeholder such as `<command>`. The skills never pre-approve `jig verify`, so it goes through your normal Bash permissions. With `--record` it appends to the plan's Log and to `.git/jig/`.
- **`jig doctor --ack`** writes one file per repo under `~/.config/jig/acks/` (or `$JIG_HOME/acks/`). Acks live outside the repo on purpose, so a repo can't ship one that silences its own warning.
- **`jig review`**, which runs `git` (and `gh` for `--pr`), never the repo's own commands, and appends to `.git/jig/reviews.jsonl`. The jig:review skill also creates throwaway git worktrees for the red team's repro tests and runs those tests there, asking first on someone else's PR.
- **`jig run`**, which starts `claude -p` sessions that spend your Anthropic budget, up to `--budget`. Each session runs in Claude Code's sandbox with settings jig writes to `.git/jig/run-settings.json`: package registries only on the network, no writes to the checks, protected tests, `.git/jig/`, git config and hooks, `.claude/` or package-manager config, no push, merge or branch switch, and no MCP servers. jig itself runs outside the sandbox. It creates and switches to a local `jig/<slug>` branch, runs the plan's checks in throwaway git worktrees, runs a fresh install there from the committed lockfile when a session changed `node_modules` (`npm ci`, or `pnpm`, `yarn` or `bun install --frozen-lockfile`, each with `--ignore-scripts`), runs `git ls-remote` against each of the repo's remotes before and after every session to see that no ref moved, commits the Log lines it writes, and writes run reports to `.git/jig/runs/`. The checks import the agent's code, so that code runs unsandboxed, with your permissions, while jig verifies. At the end of a run it shows a desktop notification (`osascript` or `notify-send`), or runs `JIG_NOTIFY` as a shell command when that is set. It never pushes.
- **`jig observe`**, which reads `.git/jig/observe.jsonl` and writes nothing.
- **`jig doctor`, `lint`, `status` and `new`**, which read files under the repo. `new` writes the plan skeleton it's asked for. The others write nothing.

If you find a way for a repository, a plan, a `checks.json` or hook input to make jig run commands, write files outside the plans folder, `.git/jig/` and `~/.config/jig/`, or send data anywhere, beyond what this page lists, please report it to us privately through [GitHub's private vulnerability reporting](https://github.com/AshwinSathian/jig/security/advisories/new) rather than in a public issue. Include the input that triggers it and what happened.

We support only the latest release.

## The hooks are guardrails, not a sandbox

The protected-test and install hooks ask before the Edit and Bash calls they recognise, or deny them in an unattended session. A shell command can still change a file, and a package can arrive some way the hook doesn't match. Use Claude Code's permission rules and sandboxing for anything that must hold; `jig run` turns the sandbox on for its sessions. `jig doctor` suggests deny rules for secrets.

## Releases

`jig-plan` is published from GitHub Actions with npm trusted publishing (OIDC), so the repository holds no npm token, and each release from 2.0.1 on carries signed provenance that links the package to the commit and workflow that built it. 2.0.0 was published by hand, before trusted publishing was set up, and has no provenance. To check:

```bash
npm install jig-plan && npm audit signatures
```
