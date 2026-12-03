// The publish job runs npm test once more before it publishes, so it must
// test what CI tested. 2.8.0's first publish didn't install the sandbox's
// tools that ci.yml installs, its tests failed and hung, and nothing was
// published. Compared here: every setup command CI runs before npm test,
// the Node version, and the checkout depth.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = join(import.meta.dirname, '..');
const read = (f) => readFileSync(join(ROOT, '.github/workflows', f), 'utf8');

// The `run:` commands of a workflow, in order (one-line form, as both use).
const runs = (yml) => [...yml.matchAll(/^\s*(?:-\s+)?run:\s*(.+)$/gm)].map((m) => m[1].trim());
const fetchDepth = (yml) => yml.match(/fetch-depth:\s*(\d+)/)?.[1] ?? '1';

export function drift(ci, publish) {
  const problems = [];
  const ciRuns = runs(ci);
  const pubRuns = runs(publish);
  const at = (list) => list.findIndex((r) => /(^|&&\s*)npm test\b/.test(r));
  const ciTest = at(ciRuns);
  const pubTest = at(pubRuns);
  if (ciTest < 0) problems.push('ci.yml runs no npm test');
  if (pubTest < 0) problems.push('publish.yml runs no npm test');
  if (ciTest < 0 || pubTest < 0) return problems;
  // Each setup step, split on &&, must appear in publish before its npm test.
  const pubBefore = pubRuns.slice(0, pubTest + 1).join(' && ').split(/\s*&&\s*/);
  for (const cmd of ciRuns.slice(0, ciTest).flatMap((r) => r.split(/\s*&&\s*/))) {
    if (!pubBefore.includes(cmd)) problems.push(`publish.yml doesn't run \`${cmd}\` before npm test, as ci.yml does`);
  }
  const matrix = ci.match(/node:\s*\[([^\]]*)\]/)?.[1].split(',').map((x) => x.trim()) ?? [];
  const pubNode = publish.match(/node-version:\s*"?(\d+)/)?.[1];
  if (!matrix.includes(pubNode)) problems.push(`publish.yml tests on Node ${pubNode}, which ci.yml's matrix (${matrix.join(', ')}) doesn't`);
  if (fetchDepth(ci) !== fetchDepth(publish)) problems.push(`publish.yml checks out with fetch-depth ${fetchDepth(publish)}, ci.yml with ${fetchDepth(ci)}`);
  return problems;
}

test('the publish job tests in the environment CI tests in', () => {
  assert.deepEqual(drift(read('ci.yml'), read('publish.yml')), []);
});

test('the check catches the drift that broke the 2.8.0 publish, and others', () => {
  const ci = read('ci.yml');
  const pub = read('publish.yml');
  // publish.yml as it was for the failed run (before 93a84aa).
  const old = execFileSync('git', ['show', '279ac9b:.github/workflows/publish.yml'], { cwd: ROOT, encoding: 'utf8' });
  assert.ok(drift(ci, old).some((p) => /apt-get install -y bubblewrap socat/.test(p)), drift(ci, old).join('\n'));
  const noApt = pub.replace(/^.*apt-get.*$/m, '');
  assert.ok(drift(ci, noApt).some((p) => /bubblewrap/.test(p)));
  assert.ok(drift(ci, pub.replace(/node-version: 24/, 'node-version: 18')).some((p) => /Node 18/.test(p)));
  assert.ok(drift(ci, pub.replace('fetch-depth: 0, ', '')).some((p) => /fetch-depth 1, ci.yml with 0/.test(p)));
  assert.ok(drift(ci.replace('npm test', 'npm run t'), pub).includes('ci.yml runs no npm test'));
  // A new CI setup step must reach publish too.
  const more = ci.replace('      - run: npm test', '      - run: sudo apt-get install -y git-lfs\n      - run: npm test');
  assert.ok(drift(more, pub).some((p) => /git-lfs/.test(p)));
});
