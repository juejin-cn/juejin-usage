import assert from 'node:assert/strict';
import test from 'node:test';

import { dismissBootSplash } from './boot-splash.ts';

test('dismissBootSplash removes the static startup shell', () => {
  let removed = 0;
  const doc = {
    getElementById: (id: string) =>
      id === 'boot-splash'
        ? {
            remove: () => {
              removed += 1;
            },
          }
        : null,
  } as unknown as Document;

  dismissBootSplash(doc);
  assert.equal(removed, 1);
});

test('dismissBootSplash ignores a document without the splash', () => {
  const doc = { getElementById: () => null } as unknown as Document;
  assert.doesNotThrow(() => dismissBootSplash(doc));
});
