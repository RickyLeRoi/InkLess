// backend/test/application/printFlow.test.js

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createDatabase } from '../../src/adapters/persistence/database.js';
import { SqliteMessageRepository } from '../../src/adapters/persistence/SqliteMessageRepository.js';
import { SqlitePrintJobRepository } from '../../src/adapters/persistence/SqlitePrintJobRepository.js';
import { SqliteUnmatchedDonationRepository } from '../../src/adapters/persistence/SqliteUnmatchedDonationRepository.js';
import { RegexModerationAdapter } from '../../src/adapters/moderation/RegexModerationAdapter.js';
import { FakePaymentAdapter } from '../../src/adapters/payment/FakePaymentAdapter.js';
import { KofiPaymentAdapter } from '../../src/adapters/payment/KofiPaymentAdapter.js';
import { InProcessPrintQueue } from '../../src/adapters/queue/InProcessPrintQueue.js';
import { ConfirmPayment } from '../../src/application/ConfirmPayment.js';
import { MatchKofiDonation } from '../../src/application/MatchKofiDonation.js';
import { RequestPrint } from '../../src/application/RequestPrint.js';
import { RetryPrint } from '../../src/application/RetryPrint.js';
import { SubmitMessage } from '../../src/application/SubmitMessage.js';
import { TrackPrintJob } from '../../src/application/TrackPrintJob.js';
import { PrintJobStatus } from '../../src/domain/PrintJob.js';

/** @type {any} */
let context;

beforeEach(() => {
  const db = createDatabase(':memory:');
  const messages = new SqliteMessageRepository(db);
  const jobs = new SqlitePrintJobRepository(db);
  const unmatchedDonations = new SqliteUnmatchedDonationRepository(db);
  const payments = new FakePaymentAdapter();
  const printQueue = new InProcessPrintQueue();

  context = {
    messages,
    jobs,
    unmatchedDonations,
    payments,
    printQueue,
    submit: new SubmitMessage({ messages, moderation: new RegexModerationAdapter() }),
    requestPrint: new RequestPrint({
      messages,
      jobs,
      payments,
      moderation: new RegexModerationAdapter(),
      publicBaseUrl: 'https://inkless.test'
    }),
    confirmPayment: new ConfirmPayment({ messages, jobs, payments, printQueue }),
    matchKofiDonation: new MatchKofiDonation({ messages, jobs, unmatchedDonations, printQueue }),
    retryPrint: new RetryPrint({ messages, jobs, printQueue }),
    track: new TrackPrintJob({ messages, jobs })
  };
});

/** @param {string} paymentRef */
function callbackBody(paymentRef) {
  return Buffer.from(JSON.stringify({ paymentRef, paid: true }), 'utf8');
}

describe('submission', () => {
  it('publishes an innocuous message straight to the board', async () => {
    const { message, verdict } = await context.submit.execute({ text: 'Buon compleanno!' });
    assert.equal(verdict, 'auto_approve');
    assert.equal(message.isPublished, true);
  });

  it('holds a doubtful message for the admin', async () => {
    const { message, verdict } = await context.submit.execute({
      text: 'chiamami allo +39 333 444 5566'
    });
    assert.equal(verdict, 'needs_review');
    assert.equal(message.status, 'pending');
  });

  it('assigns progressive Doe identities to anonymous authors', async () => {
    const first = await context.submit.execute({ text: 'primo messaggio' });
    const second = await context.submit.execute({ text: 'secondo messaggio' });
    assert.equal(first.message.author, 'Doe#001');
    assert.equal(second.message.author, 'Doe#002');
  });

  /**
   * The handle is published on the board and printed on the receipt, so an innocuous
   * message signed with an offensive name must not sail through on the body alone.
   */
  it('judges the handle as well as the message', async () => {
    const { message, verdict, reasons } = await context.submit.execute({
      text: 'Buon compleanno nonna!',
      authorInstagram: '@porcodio90'
    });

    // The body alone would have been published on the spot.
    assert.equal(verdict, 'needs_review');
    assert.equal(message.status, 'pending');
    assert.ok(reasons.includes('handle_blasphemy'));
  });

  it('lets the body decide a rejection even when the handle is clean', async () => {
    const { message, verdict } = await context.submit.execute({
      text: 'sei un frocio',
      authorInstagram: '@ricky'
    });

    assert.equal(verdict, 'reject');
    assert.equal(message.status, 'rejected');
  });

  it('keeps the reasons from both halves', async () => {
    const { reasons } = await context.submit.execute({
      text: 'chiamami al 333 444 5566',
      authorInstagram: '@ilfrociodelsud'
    });

    assert.ok(reasons.includes('phone_number'));
    assert.ok(reasons.includes('handle_hate_speech'));
  });

  it('does not burn a Doe identity when a handle is supplied', async () => {
    await context.submit.execute({ text: 'con handle', authorInstagram: '@ricky' });
    const next = await context.submit.execute({ text: 'senza handle' });
    assert.equal(next.message.author, 'Doe#001');
  });
});

describe('paid print flow', () => {
  /** @param {number} amountCents */
  async function bookPrint(amountCents) {
    const { message } = await context.submit.execute({
      text: 'un messaggio da stampare',
      authorInstagram: '@autore'
    });
    const { job, redirectUrl } = await context.requestPrint.execute({
      messageId: message.id,
      printerInstagram: '@stampatore',
      amountCents
    });
    return { message, job, redirectUrl };
  }

  it('queues the job only once the payment is confirmed', async () => {
    const { job } = await bookPrint(100);
    assert.equal(job.status, PrintJobStatus.AWAITING_PAYMENT);

    const result = await context.confirmPayment.execute(callbackBody(job.paymentRef), {});
    assert.equal(result.queued, true);

    const stored = await context.jobs.findById(job.id);
    assert.equal(stored.status, PrintJobStatus.QUEUED);
  });

  it('hands the hardware a ready-made attribution line', async () => {
    const { job } = await bookPrint(200);
    /** @type {any[]} */
    const tickets = [];
    context.printQueue.subscribe(/** @param {any} ticket */ (ticket) => tickets.push(ticket));

    await context.confirmPayment.execute(callbackBody(job.paymentRef), {});

    assert.equal(tickets.length, 1);
    assert.equal(tickets[0].attribution, 'Scritto da: @autore - Stampato da: @stampatore');
    assert.equal(tickets[0].includesVideo, true);
  });

  it('collapses the attribution when author and printer match', async () => {
    const { message } = await context.submit.execute({
      text: 'stampo il mio',
      authorInstagram: '@ricky'
    });
    const { job } = await context.requestPrint.execute({
      messageId: message.id,
      printerInstagram: '@ricky',
      amountCents: 100
    });
    /** @type {any[]} */
    const tickets = [];
    context.printQueue.subscribe(/** @param {any} ticket */ (ticket) => tickets.push(ticket));
    await context.confirmPayment.execute(callbackBody(job.paymentRef), {});

    assert.equal(tickets[0].attribution, 'Scritto e stampato da: @ricky');
  });

  it('ignores a replayed webhook instead of printing twice', async () => {
    const { job } = await bookPrint(100);
    /** @type {any[]} */
    const tickets = [];
    context.printQueue.subscribe(/** @param {any} ticket */ (ticket) => tickets.push(ticket));

    await context.confirmPayment.execute(callbackBody(job.paymentRef), {});
    const replay = await context.confirmPayment.execute(callbackBody(job.paymentRef), {});

    assert.equal(replay.queued, false);
    assert.equal(replay.reason, 'already_processed');
    assert.equal(tickets.length, 1);
  });

  it('withholds the video below two euros', async () => {
    const { job } = await bookPrint(100);
    /** @type {any[]} */
    const tickets = [];
    context.printQueue.subscribe(/** @param {any} ticket */ (ticket) => tickets.push(ticket));
    await context.confirmPayment.execute(callbackBody(job.paymentRef), {});

    assert.equal(tickets[0].includesVideo, false);
  });

  it('refuses to print a message that is not on the board', async () => {
    const { message } = await context.submit.execute({ text: 'chiamami al 333 444 5566' });
    await assert.rejects(
      () => context.requestPrint.execute({ messageId: message.id, amountCents: 100 }),
      /Only an approved message can be printed/
    );
  });

  it('moves the board counter only when paper actually came out', async () => {
    const { message, job } = await bookPrint(200);
    await context.confirmPayment.execute(callbackBody(job.paymentRef), {});

    let stored = await context.messages.findById(message.id);
    assert.equal(stored.printCount, 0);

    await context.track.start(job.id);
    await context.track.complete(job.id, 'https://r2.test/clip.mp4');

    stored = await context.messages.findById(message.id);
    assert.equal(stored.printCount, 1);

    const finished = await context.jobs.findById(job.id);
    assert.equal(finished.status, PrintJobStatus.COMPLETED);
    assert.equal(finished.videoUrl, 'https://r2.test/clip.mp4');
  });

  it('leaves the counter alone when the print fails', async () => {
    const { message, job } = await bookPrint(100);
    await context.confirmPayment.execute(callbackBody(job.paymentRef), {});
    await context.track.fail(job.id, 'printer offline');

    const stored = await context.messages.findById(message.id);
    assert.equal(stored.printCount, 0);
  });

  /**
   * A payer whose actual payment differs from what was requested — Ko-fi's donor
   * types the amount, nobody else fixes it. See ConfirmPayment#donor_controlled_amount.
   *
   * @param {string} paymentRef
   * @param {number} amountCents
   */
  function callbackBodyWithAmount(paymentRef, amountCents) {
    return Buffer.from(JSON.stringify({ paymentRef, paid: true, amountCents }), 'utf8');
  }

  it('upgrades to the video tier when the confirmed amount is higher than requested', async () => {
    const { job } = await bookPrint(100);
    /** @type {any[]} */
    const tickets = [];
    context.printQueue.subscribe(/** @param {any} ticket */ (ticket) => tickets.push(ticket));

    await context.confirmPayment.execute(callbackBodyWithAmount(job.paymentRef, 250), {});

    assert.equal(tickets[0].includesVideo, true);
    const stored = await context.jobs.findById(job.id);
    assert.equal(stored.amountCents, 250);
  });

  it('refuses a confirmation for less than the requested amount', async () => {
    const { job } = await bookPrint(100);

    await assert.rejects(
      () => context.confirmPayment.execute(callbackBodyWithAmount(job.paymentRef, 60), {}),
      /lower than the requested job/
    );

    const stored = await context.jobs.findById(job.id);
    assert.equal(stored.status, PrintJobStatus.AWAITING_PAYMENT);
  });
});

describe('matching an unmatched Ko-fi donation by hand', () => {
  /** @param {number} amountCents */
  async function bookPrint(amountCents) {
    const { message } = await context.submit.execute({
      text: 'un messaggio da stampare',
      authorInstagram: '@autore'
    });
    const { job } = await context.requestPrint.execute({
      messageId: message.id,
      printerInstagram: '@stampatore',
      amountCents
    });
    return { message, job };
  }

  /** @param {{ amountCents: number, message?: string | null }} input */
  async function logDonation({ amountCents, message = null }) {
    const donation = {
      id: `donation-${Math.random().toString(36).slice(2)}`,
      kofiTransactionId: `tx-${Math.random().toString(36).slice(2)}`,
      amountCents,
      fromName: 'Un sostenitore',
      message,
      email: 'payer@example.invalid',
      receivedAt: new Date(),
      matchedJobId: null,
      matchedAt: null
    };
    await context.unmatchedDonations.save(donation);
    return donation;
  }

  it('queues the job an admin attaches the donation to', async () => {
    const { job } = await bookPrint(100);
    const donation = await logDonation({ amountCents: 100 });
    /** @type {any[]} */
    const tickets = [];
    context.printQueue.subscribe(/** @param {any} ticket */ (ticket) => tickets.push(ticket));

    const result = await context.matchKofiDonation.execute(donation.id, job.id);

    assert.equal(result.queued, true);
    assert.equal(tickets.length, 1);
    const stored = await context.jobs.findById(job.id);
    assert.equal(stored.status, PrintJobStatus.QUEUED);
  });

  it('refuses to match the same donation twice', async () => {
    const { job } = await bookPrint(100);
    const other = await bookPrint(100);
    const donation = await logDonation({ amountCents: 100 });

    await context.matchKofiDonation.execute(donation.id, job.id);

    await assert.rejects(
      () => context.matchKofiDonation.execute(donation.id, other.job.id),
      /already matched/
    );
  });

  it('refuses a donation smaller than the job it is pointed at', async () => {
    const { job } = await bookPrint(100);
    const donation = await logDonation({ amountCents: 60 });

    await assert.rejects(
      () => context.matchKofiDonation.execute(donation.id, job.id),
      /smaller than the requested job/
    );
  });

  it('keeps the donation on the list when the job was already paid', async () => {
    const { job } = await bookPrint(100);
    await context.confirmPayment.execute(callbackBody(job.paymentRef), {});
    const donation = await logDonation({ amountCents: 500 });

    await assert.rejects(
      () => context.matchKofiDonation.execute(donation.id, job.id),
      /already paid/
    );

    assert.equal((await context.matchKofiDonation.listUnmatched()).length, 1);
    assert.equal((await context.jobs.findById(job.id)).amountCents, 100);
  });
});

/** @param {number} amountCents */
async function bookPublishedPrint(amountCents) {
  const { message } = await context.submit.execute({ text: 'un messaggio da stampare' });
  const { job } = await context.requestPrint.execute({ messageId: message.id, amountCents });
  return { message, job };
}

describe('Ko-fi donations against the real database', () => {
  const CODE = 'INK-ABCDEF';

  /** @param {number} amountCents */
  async function bookWithCode(amountCents) {
    const { job } = await bookPublishedPrint(amountCents);
    job.paymentRef = CODE;
    await context.jobs.save(job);
    return job;
  }

  /**
   * @param {string} amount
   * @param {string} transactionId
   */
  function donate(amount, transactionId) {
    const { messages, jobs, unmatchedDonations, printQueue } = context;
    const payments = new KofiPaymentAdapter({ webhookSecret: 'token', jobs, unmatchedDonations });
    const data = JSON.stringify({
      verification_token: 'token',
      kofi_transaction_id: transactionId,
      type: 'Donation',
      amount,
      message: CODE
    });
    return new ConfirmPayment({ messages, jobs, payments, printQueue }).execute(
      Buffer.from(new URLSearchParams({ data }).toString(), 'utf8'),
      {}
    );
  }

  it('queues the print and leaves nothing for the admin', async () => {
    await bookWithCode(100);

    assert.equal((await donate('1.00', 'tx-1')).queued, true);
    assert.equal((await donate('1.00', 'tx-1')).queued, false);

    assert.deepEqual(await context.matchKofiDonation.listUnmatched(), []);
  });

  it('keeps a donation below the tier, without an error Ko-fi would retry', async () => {
    const job = await bookWithCode(200);

    assert.equal((await donate('1.00', 'tx-1')).queued, false);

    const [donation] = await context.matchKofiDonation.listUnmatched();
    assert.equal(donation.amountCents, 100);
    assert.equal((await context.jobs.findById(job.id)).status, PrintJobStatus.AWAITING_PAYMENT);
  });

  it('keeps a second donation with the same code, and the job price with it', async () => {
    const job = await bookWithCode(100);
    await donate('1.00', 'tx-1');

    assert.equal((await donate('5.00', 'tx-2')).queued, false);

    const [donation] = await context.matchKofiDonation.listUnmatched();
    assert.equal(donation.kofiTransactionId, 'tx-2');
    assert.equal((await context.jobs.findById(job.id)).amountCents, 100);
  });
});

describe('printing again from the admin panel', () => {
  /** @type {any[]} */
  let tickets;

  /** @param {(jobId: string) => Promise<any>} [breakIt] */
  async function paidJob(breakIt) {
    const { message, job } = await bookPublishedPrint(200);
    await context.confirmPayment.execute(callbackBody(job.paymentRef), {});
    await context.track.start(job.id);
    if (breakIt) await breakIt(job.id);
    tickets = [];
    context.printQueue.subscribe(/** @param {any} ticket */ (ticket) => tickets.push(ticket));
    return { message, job };
  }

  it('puts a failed job back in the queue with the video it paid for', async () => {
    const { job } = await paidJob((id) => context.track.fail(id, 'printer offline'));

    await context.retryPrint.execute(job.id);

    const stored = await context.jobs.findById(job.id);
    assert.equal(stored.status, PrintJobStatus.QUEUED);
    assert.equal(stored.failureReason, null);
    assert.equal(tickets.length, 1);
    assert.equal(tickets[0].includesVideo, true);
  });

  it('recovers a job the node abandoned halfway', async () => {
    const { job } = await paidJob();

    assert.equal((await context.retryPrint.listUnfinished())[0].job.id, job.id);
    await context.retryPrint.execute(job.id);

    assert.deepEqual(await context.retryPrint.listUnfinished(), []);
  });

  it('refuses a job that was printed, or never paid', async () => {
    const { job: printed } = await paidJob((id) => context.track.complete(id));
    const { job: unpaid } = await bookPublishedPrint(100);

    await assert.rejects(() => context.retryPrint.execute(printed.id), /Cannot move from "completed"/);
    await assert.rejects(() => context.retryPrint.execute(unpaid.id), /Cannot move/);
    assert.equal(tickets.length, 0);
  });

  it('refuses a message taken off the board since', async () => {
    const { message, job } = await paidJob((id) => context.track.fail(id, 'printer offline'));
    const stored = await context.messages.findById(message.id);
    stored.reject();
    await context.messages.save(stored);

    await assert.rejects(() => context.retryPrint.execute(job.id), /Only an approved message/);
  });

  it('accepts a start the node had to repeat', async () => {
    const { job } = await paidJob();
    assert.equal((await context.track.start(job.id)).status, PrintJobStatus.PRINTING);
  });
});

describe('a message taken off the board after the checkout', () => {
  /** @returns {Promise<{ message: any, job: any }>} */
  async function bookedPrint() {
    const { message } = await context.submit.execute({ text: 'un messaggio da stampare' });
    const { job } = await context.requestPrint.execute({ messageId: message.id, amountCents: 100 });
    return { message, job };
  }

  /** @param {string} id */
  async function takeDown(id) {
    const message = await context.messages.findById(id);
    message.reject();
    await context.messages.save(message);
  }

  it('is not printed, and the paid job waits for the admin', async () => {
    const { message, job } = await bookedPrint();
    /** @type {any[]} */
    const tickets = [];
    context.printQueue.subscribe((/** @type {any} */ ticket) => tickets.push(ticket));

    await takeDown(message.id);
    const result = await context.confirmPayment.execute(callbackBody(job.paymentRef), {});

    assert.deepEqual(result, { queued: false, jobId: job.id, reason: 'message_not_published' });
    assert.equal(tickets.length, 0);
    const [unfinished] = await context.retryPrint.listUnfinished();
    assert.equal(unfinished.job.id, job.id);
    assert.equal(unfinished.job.failureReason, 'message_not_published');
  });

  it('is refused at the printer when it was already queued', async () => {
    const { message, job } = await bookedPrint();
    await context.confirmPayment.execute(callbackBody(job.paymentRef), {});
    await takeDown(message.id);

    const refused = await context.track.start(job.id);

    assert.equal(refused.status, PrintJobStatus.FAILED);
    assert.equal(refused.failureReason, 'message_not_published');
  });

  it('can still be completed when it was already on paper', async () => {
    const { message, job } = await bookedPrint();
    await context.confirmPayment.execute(callbackBody(job.paymentRef), {});
    await context.track.start(job.id);
    await takeDown(message.id);

    const completed = await context.track.complete(job.id);

    assert.equal(completed.status, PrintJobStatus.COMPLETED);
    assert.equal((await context.messages.findById(message.id)).printCount, 0);
  });
});

describe('the name of who pays', () => {
  it('is judged before the payment', async () => {
    const { message } = await context.submit.execute({ text: 'un messaggio da stampare' });
    await assert.rejects(
      () =>
        context.requestPrint.execute({
          messageId: message.id,
          printerInstagram: '@porcodio90',
          amountCents: 100
        }),
      /scontrino/
    );
    assert.deepEqual(await context.jobs.findUnfinished(), []);
  });
});
