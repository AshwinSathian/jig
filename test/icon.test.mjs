// The plugin directory's icon rules: a square PNG, 512 to 2048 px a side,
// under 2 MB, at .claude-plugin/icon.png (claude plugin validate, 2.1.330).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { URL } from 'node:url';

const p = new URL('../.claude-plugin/icon.png', import.meta.url);

test('icon.png is a square PNG of 512 to 2048 px, under 2 MB', () => {
  const b = readFileSync(p);
  assert.deepEqual([...b.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'PNG signature');
  assert.equal(b.subarray(12, 16).toString('latin1'), 'IHDR');
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
  assert.equal(w, h, `square (${w}x${h})`);
  assert.ok(w >= 512 && w <= 2048, `${w} px`);
  assert.ok(statSync(p).size < 2 * 1024 * 1024, 'under 2 MB');
});
