import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { shouldResetViewportTransform } from '../lib/review/video-viewport.ts';

void test('review video viewport retains zoom/pan across relay segments of the same case and resets across cases', () => {
  assert.equal(shouldResetViewportTransform('case-a', 'case-a'), false);
  assert.equal(shouldResetViewportTransform('case-a', 'case-b'), true);

  const viewportSource = readFileSync(
    join(import.meta.dirname, '..', 'components/review-video-viewport.tsx'),
    'utf8',
  );
  assert.match(viewportSource, /else if \(previousMedia !== mediaIdentity\)/u);
  assert.match(viewportSource, /useLayoutEffect\([\s\S]*?\}, \[caseIdentity\]\)/u);
});
