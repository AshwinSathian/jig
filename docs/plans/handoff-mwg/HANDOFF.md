# Hand-off: what the owner does before the announcement

Written 2026-11-30 from the handoff-mwg plan. Evidence for each item is in this folder.

## 1. Ask GitHub Support to purge the old commits

Pull requests #1 to #18 still have `refs/pull/<n>/head` pointing at pre-rewrite commits, so github.com serves the old commits by SHA. That's every PR opened before the rewrite, not only #4, #5 and #15. #4, #5 and #15 also keep the old text in their description edit history. Only GitHub Support can remove either.

The request text, with all 123 old SHAs and the 18 PR head SHAs, is kept out of this repo, since a public list of SHAs would point readers at the old text until it's purged. It sits in the session scratchpad (`github-support-request.txt`) until the owner says where to keep it. It names no private project. Submit it at https://support.github.com/contact, naming the repository. GitHub's "Removing sensitive data from a repository" guide sends this case to Support.

How the SHAs were found: the pre-rewrite bundle was cloned, and its commits were compared with `git rev-list main --tags`. 123 of its 124 commits are not in the published history, and 37 of them mention a private name in a message or diff. `gh api repos/AshwinSathian/jig/pulls/<n>` gives each PR's head, and all 18 heads are among the 123.

## 2. Deprecate npm versions

This machine isn't logged in to npm. Run:

```bash
npm deprecate jig-plan@0.0.0-stage "Pre-release placeholder; use jig-plan@latest"
npm view jig-plan@0.0.0-stage deprecated      # should print the message
```

Recommended, not run: deprecate every release with a known install-gate bypass. That is 2.4.1 to 2.4.5 (the declared-install skip, removed in 2.4.6), 2.6.0 to 2.6.2 (heredoc-skip spellings fixed in 2.6.3), and 2.0.0, which has no provenance (SECURITY.md says so). The simplest form is one range, run once 2.7.0 is on npm:

```bash
npm deprecate 'jig-plan@<2.7.0' "Older install-gate releases had bypasses fixed later; use jig-plan@latest"
npm view jig-plan@2.6.3 deprecated
```

A range under 2.7.0 doesn't match the `0.0.0-stage` prerelease, which is why that one has its own command. A narrower choice is to deprecate only `2.0.0`, `2.4.1` to `2.4.5` and `2.6.0` to `2.6.2` by name.

## 3. The local release-2.0.1 branch

- `git ls-remote --heads origin` lists only `main`, so the branch isn't on GitHub.
- `git cherry -v main release-2.0.1` marks 6 commits `+`. That's expected: the rewrite changed their patch ids.
- `git diff v2.0.1 release-2.0.1` is 3 files and 8 lines (docs/design.md, docs/plans/jig-v2/PLAN.md, docs/research/2026-11-adversarial-review.md). Every changed line swaps a private name for its replacement. So the branch holds nothing main lacks except the old names.

To remove it, and the old objects in this clone (neither can be undone):

```bash
git branch -D release-2.0.1
git reflog expire --expire=now --all && git gc --prune=now
```

## 4. Heredoc body skip: keep (a) or remove (b)

Measured across 31 local git repos (jig itself left out), counting commit messages that would ask if the hook read a heredoc commit body:

| | messages | would ask under (b) | under (a), today |
|---|---|---|---|
| all commits | 7,592 | 40 (0.53%) | 1 |
| agent-written (Claude co-author trailer) | 4,887 | 36 (0.74%) | — |

With jig included it's 50 of 7,748. Under (b), about one agent commit in 135 gets an ask (a denial in `-p`), and `git commit -F <file>` is the way around it. The skip was patched in 2.6.0, 2.6.1, 2.6.2 and 2.6.3, and every security review found another spelling.

## 5. Live hook runs

- `node evals/hooks-live.mjs`: 11/11, $0.10 (`live/hooks-live.txt`).
- One `claude -p` session in a scratch repo with `--plugin-dir` pointing at this tree and gates enforced, $0.10 (`live/outcomes.txt`, `live/details.md`, `live/hooks-debug.txt`):
  - Claude Code's `git commit -m "$(cat <<'EOF' ...)"` with "npm i left-pad" in the message: no ask, committed.
  - `npx tsc` with a local `node_modules/.bin/tsc`: no ask, the local stub ran.
  - `npm i left-pad`: asked, with the dependency wording.
  - `npx -y <name>@latest` while `--allowedTools` allowed `Bash(npx:*)`: still asked, with the runner wording. An allow rule doesn't override a hook's ask, as the permissions docs say.
  - Stop with an unverified change: blocked ("files changed and no `jig verify` has run a check").
  - After the session, in the same fixture: a failing `jig verify --record` made Stop block on rounds, and a passing one let Stop through (`live/stop-direct.txt`). This used `jig hook stop` directly, because the session's second Stop runs with `stop_hook_active`, which never blocks.
- One scoring mistake was fixed by hand: the first scoring matched `npm i left-pad` against the commit command, whose message contains it, and wrote `no-ask`. The tool result shows the ask; `details.md` says so.
