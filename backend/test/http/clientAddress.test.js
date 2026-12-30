// backend/test/http/clientAddress.test.js

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { composeApp } from '../../src/composition.js';
import { loadConfig } from '../../src/config/env.js';
import { networkOf } from '../../src/http/clientAddress.js';
import { buildServer } from '../../src/http/server.js';

/** @type {any} */
let app;
/** @type {import('fastify').FastifyInstance} */
let server;

const ADMIN_AUTH = `Basic ${Buffer.from('admin:inkless-dev').toString('base64')}`;
const WRONG_AUTH = `Basic ${Buffer.from('admin:not-the-password').toString('base64')}`;

/**
 * Two submissions per hour, so the third is the one that has to be refused. Keeping
 * the budget tiny keeps the test from making sixty requests to prove a point.
 */
beforeEach(async () => {
  const config = {
    ...loadConfig(),
    databasePath: ':memory:',
    rateLimit: { submissionsPerHour: 2, printsPerHour: 2 }
  };
  app = composeApp(config);
  server = await buildServer(app);
});

afterEach(async () => {
  await server.close();
});

/**
 * @param {Record<string, string>} headers
 */
async function submit(headers) {
  return server.inject({
    method: 'POST',
    url: '/api/messages',
    headers,
    payload: { text: `un messaggio innocuo numero ${Math.random()}` }
  });
}

describe('rate limiting is keyed on something the caller cannot choose', () => {
  it('does not hand out a fresh budget per forged X-Forwarded-For', async () => {
    // 20260831 ++ RG #forgeable_client_ip
    // The regression this exists for: with trustProxy:true, request.ip was the leftmost
    // XFF entry, so rotating this header reset the counter on every request and the
    // "3 messages per hour" rule was decorative.
    assert.equal((await submit({ 'x-forwarded-for': '203.0.113.1' })).statusCode, 201);
    assert.equal((await submit({ 'x-forwarded-for': '203.0.113.2' })).statusCode, 201);

    const third = await submit({ 'x-forwarded-for': '203.0.113.3' });
    assert.equal(third.statusCode, 429, 'a forged forwarding header must not reset the budget');
  });

  it('still separates two genuine visitors seen by Cloudflare', async () => {
    // The flip side: the fix must not collapse the whole internet into one bucket.
    // CF-Connecting-IP is written by the edge, so these really are two people.
    assert.equal((await submit({ 'cf-connecting-ip': '203.0.113.10' })).statusCode, 201);
    assert.equal((await submit({ 'cf-connecting-ip': '203.0.113.10' })).statusCode, 201);
    assert.equal((await submit({ 'cf-connecting-ip': '203.0.113.10' })).statusCode, 429);

    const other = await submit({ 'cf-connecting-ip': '203.0.113.11' });
    assert.equal(other.statusCode, 201, 'a different visitor must get their own budget');
  });
});

describe('admin login throttling', () => {
  it('counts failed attempts per socket, not per claimed address', async () => {
    // Without this the 30/minute ceiling is worthless: one header per guess and the
    // password can be attacked at full speed.
    let refused = 0;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const response = await server.inject({
        method: 'GET',
        url: '/api/admin/messages',
        headers: {
          authorization: WRONG_AUTH,
          'x-forwarded-for': `198.51.100.${attempt}`,
          'cf-connecting-ip': `198.51.100.${attempt}`
        }
      });
      if (response.statusCode === 429) refused += 1;
    }

    assert.ok(refused > 0, 'rotating headers must not buy an unlimited number of guesses');
  });

  it('lets the real admin through before the throttle bites', async () => {
    const response = await server.inject({
      method: 'GET',
      url: '/api/admin/messages',
      headers: { authorization: ADMIN_AUTH }
    });
    assert.equal(response.statusCode, 200);
  });
});

describe('GET /api/admin/hardware', () => {
  it('reports the node state to an authenticated admin', async () => {
    const response = await server.inject({
      method: 'GET',
      url: '/api/admin/hardware',
      headers: { authorization: ADMIN_AUTH }
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().online, false);
  });

  it('refuses an anonymous caller', async () => {
    const response = await server.inject({ method: 'GET', url: '/api/admin/hardware' });
    assert.equal(response.statusCode, 401);
  });

  it('is no longer readable from the public health endpoint', async () => {
    const response = await server.inject({ method: 'GET', url: '/health' });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().hardwareOnline, undefined);
  });
});

describe('IPv6 visitors', () => {
  it('share one budget per /64', async () => {
    assert.equal((await submit({ 'cf-connecting-ip': '2001:db8:1:2::1' })).statusCode, 201);
    assert.equal((await submit({ 'cf-connecting-ip': '2001:db8:1:2:a:b:c:d' })).statusCode, 201);
    assert.equal((await submit({ 'cf-connecting-ip': '2001:db8:1:2::ffff' })).statusCode, 429);
    assert.equal((await submit({ 'cf-connecting-ip': '2001:db8:1:3::1' })).statusCode, 201);
  });

  it('are recognised however the address is written', () => {
    assert.equal(networkOf('2001:0DB8:0001:0002:0000:0000:0000:0001'), '2001:db8:1:2::/64');
    assert.equal(networkOf('2001:db8:1:2::9'), '2001:db8:1:2::/64');
    assert.equal(networkOf('::1'), '0:0:0:0::/64');
    assert.equal(networkOf('fe80::1%en0'), 'fe80:0:0:0::/64');
  });

  it('do not change how IPv4 is counted', () => {
    assert.equal(networkOf('203.0.113.7'), '203.0.113.7');
    assert.equal(networkOf('::ffff:203.0.113.7'), '203.0.113.7');
    assert.equal(networkOf('unknown'), 'unknown');
  });
});

describe('job page streams', () => {
  it('are capped per visitor and released when closed', async () => {
    const { message } = await app.submitMessage.execute({ text: 'un messaggio innocuo' });
    const { job } = await app.requestPrint.execute({ messageId: message.id, amountCents: 100 });
    await server.listen({ port: 0, host: '127.0.0.1' });
    const { port } = /** @type {import('node:net').AddressInfo} */ (server.server.address());

    const abort = new AbortController();
    /** @param {string} visitor @param {AbortSignal} [signal] */
    const open = (visitor, signal = abort.signal) =>
      fetch(`http://127.0.0.1:${port}/api/jobs/${job.id}/stream`, {
        signal,
        headers: { 'cf-connecting-ip': visitor }
      });

    try {
      const first = new AbortController();
      assert.equal((await open('203.0.113.1', first.signal)).status, 200);
      for (let i = 0; i < 9; i += 1) assert.equal((await open('203.0.113.1')).status, 200);
      assert.equal((await open('203.0.113.1')).status, 429);
      assert.equal((await open('203.0.113.2')).status, 200);

      first.abort();
      let status = 429;
      for (let i = 0; i < 40 && status === 429; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        status = (await open('203.0.113.1')).status;
      }
      assert.equal(status, 200);
    } finally {
      abort.abort();
    }
  });
});
