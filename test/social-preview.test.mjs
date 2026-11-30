// The social preview shows jig's real output. Every line marked class="run"
// in docs/assets/social-preview.svg must appear in the README's generated
// "A real run" block, which test/readme-run.test.mjs keeps true to the CLI.
// A trailing ellipsis marks a line cut short.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const unescape = (t) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

test('every terminal line in the social preview is real jig output', () => {
  const readme = read('README.md');
  const run = readme.slice(readme.indexOf('<!-- run:start -->'), readme.indexOf('<!-- run:end -->'));
  assert.ok(run.length > 100, 'README has a generated run block');
  const lines = [...read('docs/assets/social-preview.svg').matchAll(/<text[^>]*class="[^"]*\brun\b[^"]*"[^>]*>([^<]*)<\/text>/g)].map((m) => unescape(m[1]).replace(/…$/, ''));
  assert.ok(lines.length >= 8, `${lines.length} run lines`);
  for (const l of lines) assert.ok(run.includes(l), `not in the README run: ${l}`);
});

test('the preview is 1280x640 and uses the icon colours', () => {
  const svg = read('docs/assets/social-preview.svg');
  assert.match(svg, /width="1280" height="640"/);
  for (const c of ['#c8371e', '#141210', '#efebe5']) assert.ok(svg.includes(c) && read('docs/assets/icon.svg').includes(c), c);
});
