// frontend/test/router.test.js

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { hashUrlForPath } from '../src/router.js';

it('turns the return path of a checkout into the job page', () => {
  assert.equal(hashUrlForPath('/job/abc-123'), '/#/job/abc-123');
  assert.equal(hashUrlForPath('/job/abc-123/'), '/#/job/abc-123');
});

it('leaves every other path alone', () => {
  for (const path of ['/', '/job', '/job/', '/job/a/b', '/bacheca']) {
    assert.equal(hashUrlForPath(path), null, path);
  }
});
