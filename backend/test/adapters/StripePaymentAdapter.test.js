// backend/test/adapters/StripePaymentAdapter.test.js

import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, it } from 'node:test';
import { StripePaymentAdapter } from '../../src/adapters/payment/StripePaymentAdapter.js';

const WEBHOOK_SECRET = 'whsec-for-tests';
const adapter = new StripePaymentAdapter({ secretKey: 'sk-for-tests', webhookSecret: WEBHOOK_SECRET });

/**
 * @param {string} type
 * @param {string} paymentStatus
 * @param {string} [secret]
 */
function deliver(type, paymentStatus, secret = WEBHOOK_SECRET) {
  const body = JSON.stringify({
    type,
    data: { object: { id: 'cs_1', amount_total: 200, payment_status: paymentStatus } }
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return adapter.verifyCallback(Buffer.from(body, 'utf8'), {
    'stripe-signature': `t=${timestamp},v1=${signature}`
  });
}

describe('StripePaymentAdapter.verifyCallback', () => {
  it('confirms a session paid on the spot', async () => {
    assert.deepEqual(await deliver('checkout.session.completed', 'paid'), {
      paymentRef: 'cs_1',
      amountCents: 200,
      paid: true
    });
  });

  it('waits for the money when a delayed method only completed the session', async () => {
    assert.equal((await deliver('checkout.session.completed', 'unpaid')).paid, false);
  });

  it('confirms a delayed method once it settles', async () => {
    assert.equal((await deliver('checkout.session.async_payment_succeeded', 'paid')).paid, true);
  });

  it('never takes a failed delayed payment for a paid one', async () => {
    assert.equal((await deliver('checkout.session.async_payment_failed', 'unpaid')).paid, false);
  });

  it('refuses a signature made with another secret', async () => {
    await assert.rejects(
      () => deliver('checkout.session.completed', 'paid', 'whsec-forged'),
      /signature does not match/
    );
  });
});
