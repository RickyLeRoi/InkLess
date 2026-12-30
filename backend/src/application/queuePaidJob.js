// backend/src/application/queuePaidJob.js

import { NotFoundError } from '../domain/errors.js';
import { formatAttribution } from '../domain/identity.js';
import { MESSAGE_NOT_PUBLISHED } from '../domain/PrintJob.js';

/**
 * The tail shared by ConfirmPayment and MatchKofiDonation once a job is known to be
 * paid: mark it, persist it, and hand the hardware node a ticket. Split out so the two
 * call sites — a provider webhook and an admin's manual match — cannot drift apart on
 * what "paid" actually queues.
 *
 * @param {object} deps
 * @param {import('../ports/MessageRepository.js').MessageRepository} deps.messages
 * @param {import('../ports/PrintJobRepository.js').PrintJobRepository} deps.jobs
 * @param {import('../ports/PrintQueuePort.js').PrintQueuePort} deps.printQueue
 * @param {import('../domain/PrintJob.js').PrintJob} job
 * 20261230 ** RG #removed_after_payment
 * The message may have left the board while the payer was at the checkout. The payment is
 * recorded and the job goes to the admin's unfinished list: whether to refund it or to
 * publish and print again is a person's call.
 *
 * @returns {Promise<{ queued: boolean, jobId: string | null, reason?: string }>}
 */
export async function queuePaidJob({ messages, jobs, printQueue }, job) {
  const justQueued = job.markPaid();
  await jobs.save(job);

  if (!justQueued) {
    return { queued: false, jobId: job.id, reason: 'already_processed' };
  }

  const message = await messages.findById(job.messageId);
  if (!message) throw new NotFoundError('Message', job.messageId);

  if (!message.isPublished) {
    job.fail(MESSAGE_NOT_PUBLISHED);
    await jobs.save(job);
    return { queued: false, jobId: job.id, reason: MESSAGE_NOT_PUBLISHED };
  }

  await publishTicket(printQueue, job, message);
  return { queued: true, jobId: job.id };
}

/**
 * @param {import('../ports/PrintQueuePort.js').PrintQueuePort} printQueue
 * @param {import('../domain/PrintJob.js').PrintJob} job
 * @param {import('../domain/Message.js').Message} message
 */
export async function publishTicket(printQueue, job, message) {
  await printQueue.publish({
    jobId: job.id,
    text: message.text,
    attribution: formatAttribution(
      message.author,
      job.printerInstagram ? `@${job.printerInstagram}` : null
    ),
    includesVideo: job.includesVideo
  });
}
