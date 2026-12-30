// backend/test/config/env.test.js

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { loadConfig } from '../../src/config/env.js';

const CREDENTIALS = {
  CORS_ORIGIN: 'https://inkless.test',
  ADMIN_USER: 'ricky',
  ADMIN_PASSWORD: 'a-real-password',
  HARDWARE_TOKEN: 'a-real-token'
};

/** @type {NodeJS.ProcessEnv} */
let original;
beforeEach(() => {
  original = { ...process.env };
  for (const name of ['NODE_ENV', ...Object.keys(CREDENTIALS)]) delete process.env[name];
});
afterEach(() => {
  process.env = original;
});

describe('loadConfig', () => {
  it('means production when NODE_ENV is missing or unknown', () => {
    assert.throws(loadConfig, /CORS_ORIGIN/);
    Object.assign(process.env, CREDENTIALS);
    assert.equal(loadConfig().isProduction, true);
    process.env.NODE_ENV = 'prod';
    assert.equal(loadConfig().isProduction, true);
  });

  it('refuses an empty credential, in development too', () => {
    for (const environment of ['production', 'development']) {
      for (const name of ['ADMIN_USER', 'ADMIN_PASSWORD', 'HARDWARE_TOKEN']) {
        Object.assign(process.env, CREDENTIALS, { NODE_ENV: environment, [name]: '' });
        assert.throws(loadConfig, new RegExp(name), `${environment} ${name}`);
      }
    }
  });

  it('keeps the development defaults when asked for', () => {
    process.env.NODE_ENV = 'development';
    assert.equal(loadConfig().admin.user, 'admin');
  });
});
