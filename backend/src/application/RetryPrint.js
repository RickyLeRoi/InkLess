// backend/src/application/RetryPrint.js

import { NotFoundError, ValidationError } from '../domain/errors.js';
import { publishTicket } from './queuePaidJob.js';

/**
 * 20261227 ++ RG #paid_job_must_be_recoverable
 * The admin's way out for a print somebody paid for and never got: the printer failed,
 * or the node died halfway and left the job in "printing".
 */
export class RetryPrint {
  /**
   * @param {object} deps
   * @param {import('../ports/MessageRepository.js').MessageRepository} deps.messages
   * @param {import('../ports/PrintJobRepository.js').PrintJobRepository} deps.jobs
   * @param {import('../ports/PrintQueuePort.js').PrintQueuePort} deps.printQueue
   */
  constructor({ messages, jobs, printQueue }) {
    this.messages = messages;
    this.jobs = jobs;
    this.printQueue = printQueue;
  }

  async listUnfinished() {
    const jobs = await this.jobs.findUnfinished();
    return Promise.all(
      jobs.map(async (job) => ({ job, message: await this.messages.findById(job.messageId) }))
    );
  }

  /**
   * @param {string} jobId
   * @returns {Promise<import('../domain/PrintJob.js').PrintJob>}
   */
  async execute(jobId) {
    const job = await this.jobs.findById(jobId);
    if (!job) throw new NotFoundError('PrintJob', jobId);

    const message = await this.messages.findById(job.messageId);
    if (!message) throw new NotFoundError('Message', job.messageId);
    if (!message.isPublished) {
      throw new ValidationError('Only an approved message can be printed');
    }

    job.requeue();
    await this.jobs.save(job);
    await publishTicket(this.printQueue, job, message);
    return job;
  }
}
