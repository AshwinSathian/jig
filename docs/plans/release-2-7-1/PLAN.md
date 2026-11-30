# 2.7.1: social preview, npm README and metadata

Status: shipped · Tier: brief · Baseline: 61de4fe · Updated: 2026-11-30
Now: shipped as 2.7.1; owner uploads the social preview.

## Outcome
The npm page shows the corrected README, has keywords, and uses the same "ask before" description as the GitHub repo. A new social preview in the icon's colours sits in ~/Downloads for the owner to upload, and its source is in the repo with a test that keeps its terminal lines true to what jig prints.
Done when:
- `node --test test/social-preview.test.mjs test/release.test.mjs` passes
- `npm view jig-plan@2.7.1 keywords` lists the keywords

## Decisions
- [one-way] Publish 2.7.1 to npm. Reason: npm shows a package's README and metadata only as of its last publish. Decided: owner 2026-11-30
- The preview's terminal lines are copied from the README's generated "A real run" block, and a test fails if one stops appearing there. Reason: the old preview carried an annotation jig never prints.
- package.json, plugin.json and marketplace.json share one description, checked by test/release.test.mjs. Reason: the three drifted from the repo description, which said "stop" where the hooks ask.
- SVG sources go in `docs/assets/`, not in the npm package. Reason: GitHub takes the preview by upload only (no API), so the repo keeps the source and the owner uploads the PNG.

## Out of scope
- Uploading the preview: GitHub has no API for it; the owner does it in Settings.

## Questions
- None.

## Assumptions
- 1280x640 PNG, the size GitHub recommends; text kept 48 px inside each edge so LinkedIn's 1.91:1 crop loses nothing.

## Slices

### S1: Preview, metadata, release [done]
Goal: preview SVG and PNG, test, aligned descriptions and keywords, 2.7.1 released and on npm.
Touch: `docs/assets/social-preview.svg (new)`, `docs/assets/icon.svg (new)`, `test/social-preview.test.mjs (new)`, `test/release.test.mjs`, `package.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `cli/jig.mjs`, `CHANGELOG.md`, `README.md`, `CONTRIBUTING.md`
Checks: `node --test test/social-preview.test.mjs test/release.test.mjs`
- Risk: the PNG renders with a fallback font and text overflows its panel. Detect: look at the rendered PNG at full size. Fallback: shorten the line or drop to a smaller size.

## Log
- 2026-11-30: Plan started at 61de4fe.
- 2026-11-30: Approved by agent; the one-way door (publishing) was decided by the owner's request.
- 2026-11-30 13:55: jig verify S1: S1.1 pass
- 2026-11-30: Preview rendered with headless Chrome (Quick Look zooms SVGs, so it can't be used) to ~/Downloads/jig-social-preview.png, 1280x640, 89 KB; checked by eye. The drift test failed when one line was changed to `7 !== 5`. The marketplace.json edit was redone as a string replace so the file's compact formatting stays.
- 2026-11-30: S1 done. PR #26 merged with green CI. v2.7.1 published with SLSA provenance. `npm view jig-plan@2.7.1` shows the keywords, the new description, and a README with the 660-token line.
