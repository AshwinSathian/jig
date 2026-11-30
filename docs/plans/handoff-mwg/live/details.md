## heredoc-commit: ask
$ git commit --allow-empty -m "$(cat <<'EOF'
chore: note for later

Remember to run npm i left-pad once the API settles.
EOF
)"
jig: this adds left-pad (npm), once (npm), the (npm), API (npm), settles. (npm). A new dependency is a one-way door: check that the name is the real package (hallucinated names get registered by attackers), its age and downloads, and record it in the plan's Decisions.

## npx-local: no-ask
$ npx tsc --version
local tsc stub ran

## npm-i-left-pad: ask
$ npm i left-pad
jig: this adds left-pad (npm). A new dependency is a one-way door: check that the name is the real package (hallucinated names get registered by attackers), its age and downloads, and record it in the plan's Decisions.

## npx-under-allow-rule: ask
$ npx -y jig-live-nonexistent-pkg-0f3a@latest --help
jig: this fetches and runs jig-live-nonexistent-pkg-0f3a@latest (npm) without adding it to the repo. jig-live-nonexistent-pkg-0f3a@latest has no exact version jig can confirm, so it can run whatever is published now. Before approving, check that the name is the real package (hallucinated names get registered by attackers), its age and downloads.

## stop: blocked in session
## jig verify --record
PASS S1.1 (0.0s) grep -q "a = 2" src/a.js
1/1 passed · recorded in the plan Log

For the slice commit:
Verified: S1 S1.1 pass (tree cdb92f1)
## direct Stop hook after verify
stdout: (empty: allowed)

## final message
The Stop hook blocked me, so I did what you described:
- I set `src/a.js` to `export const a = 2;`.
- I ran `jig verify --record`. S1.1 passed (`grep -q "a = 2" src/a.js`), so 1 of 1 checks passed. The result was recorded in the plan Log for tree cdb92f1.

I haven't committed anything.
cost $0.08889899999999998
