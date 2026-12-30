// backend/src/http/routes/publicRoutes.js

import { MESSAGE_MAX_LENGTH } from '../../domain/text.js';
import { MINIMUM_PRINT_CENTS } from '../../domain/PrintJob.js';
import { publicClientKey } from '../clientAddress.js';
import { openEventStream } from '../sse.js';

// 20261230 ++ RG #sse_connection_cap
// The rate limit counts requests, and a stream is one request that stays open for an hour.
const MAX_STREAMS_PER_CLIENT = 10;
const MAX_STREAMS = 300;

const submitSchema = {
  body: {
    type: 'object',
    required: ['text'],
    additionalProperties: false,
    properties: {
      text: { type: 'string', minLength: 1, maxLength: MESSAGE_MAX_LENGTH },
      authorInstagram: { type: 'string', maxLength: 31 }
    }
  }
};

const boardSchema = {
  querystring: {
    type: 'object',
    additionalProperties: false,
    properties: {
      search: { type: 'string', maxLength: 100 },
      limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
      offset: { type: 'integer', minimum: 0, default: 0 }
    }
  }
};

const printSchema = {
  body: {
    type: 'object',
    required: ['amountCents'],
    additionalProperties: false,
    properties: {
      amountCents: { type: 'integer', minimum: MINIMUM_PRINT_CENTS, maximum: 100_000 },
      printerInstagram: { type: 'string', maxLength: 31 }
    }
  }
};

/**
 * @param {import('fastify').FastifyInstance} fastify
 * @param {any} options
 */
export async function publicRoutes(fastify, options) {
  const { config, submitMessage, listBoard, moderateMessage, requestPrint, trackPrintJob, jobEvents } =
    options;

  /** @type {Map<string, number>} */
  const streamsByClient = new Map();
  let openStreams = 0;

  fastify.post(
    '/messages',
    {
      schema: submitSchema,
      config: {
        rateLimit: {
          max: config.rateLimit.submissionsPerHour,
          timeWindow: '1 hour'
        }
      }
    },
    async (request, reply) => {
      const body = /** @type {{ text: string, authorInstagram?: string }} */ (request.body);
      const { message, verdict, reasons, matches } = await submitMessage.execute(body);
      return reply.status(201).send({
        id: message.id,
        status: message.status,
        author: message.author,
        moderation: { verdict, reasons, matches }
      });
    }
  );

  fastify.get('/messages', { schema: boardSchema }, async (request) => {
    const query = /** @type {import('../../ports/MessageRepository.js').BoardQuery} */ (
      request.query
    );
    return listBoard.execute(query);
  });

  fastify.get(
    '/messages/status',
    {
      schema: {
        querystring: {
          type: 'object',
          required: ['ids'],
          additionalProperties: false,
          properties: { ids: { type: 'string', maxLength: 2000 } }
        }
      }
    },
    async (request) => {
      const query = /** @type {{ ids: string }} */ (request.query);
      const ids = query.ids.split(',').filter(Boolean).slice(0, 50);
      return { items: await listBoard.statusOf(ids) };
    }
  );

  // Static '/messages/status' above wins over this one in the router; the deep link
  // from a shared receipt lands here.
  fastify.get('/messages/:id', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    return listBoard.publicMessage(id);
  });

  // 20260902 ++ RG #appeal
  // Same hourly budget as a submission: this is the one route that lets an anonymous
  // caller put something back in front of the admin, so it gets the same ceiling.
  fastify.post(
    '/messages/:id/appeal',
    {
      config: {
        rateLimit: { max: config.rateLimit.submissionsPerHour, timeWindow: '1 hour' }
      }
    },
    async (request) => {
      const { id } = /** @type {{ id: string }} */ (request.params);
      const message = await moderateMessage.requestAppeal(id);
      return { id: message.id, status: message.status, appealed: message.appealRequested };
    }
  );

  fastify.post(
    '/messages/:id/print',
    {
      schema: printSchema,
      config: {
        rateLimit: { max: config.rateLimit.printsPerHour, timeWindow: '1 hour' }
      }
    },
    async (request, reply) => {
      const { id } = /** @type {{ id: string }} */ (request.params);
      const body = /** @type {{ amountCents: number, printerInstagram?: string }} */ (
        request.body
      );

      const { job, redirectUrl, redirectMode } = await requestPrint.execute({
        messageId: id,
        printerInstagram: body.printerInstagram,
        amountCents: body.amountCents
      });
      // paymentRef doubles as the code a Ko-fi payer must carry into the donation
      // message; harmless to show for Stripe/PayPal, where nobody types it anywhere.
      return reply
        .status(201)
        .send({ jobId: job.id, redirectUrl, redirectMode: redirectMode ?? 'navigate', paymentRef: job.paymentRef });
    }
  );

  fastify.get('/jobs/:id', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const job = await trackPrintJob.status(id);
    return job.toPublicJSON();
  });

  // Keeps the payer's tab updated while the queue drains.
  fastify.get('/jobs/:id/stream', async (request, reply) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const job = await trackPrintJob.status(id);

    const client = publicClientKey(request);
    const clientStreams = streamsByClient.get(client) ?? 0;
    if (clientStreams >= MAX_STREAMS_PER_CLIENT || openStreams >= MAX_STREAMS) {
      return reply
        .status(429)
        .send({ error: 'TOO_MANY_STREAMS', message: 'Troppe pagine aperte: chiudine qualcuna' });
    }
    // Gone while the job was being read: its close event has already fired.
    if (reply.raw.destroyed) return reply;

    streamsByClient.set(client, clientStreams + 1);
    openStreams += 1;
    reply.raw.once('close', () => {
      openStreams -= 1;
      const left = (streamsByClient.get(client) ?? 1) - 1;
      if (left > 0) streamsByClient.set(client, left);
      else streamsByClient.delete(client);
    });

    const stream = openEventStream(request, reply);
    stream.send('status', job.toPublicJSON());

    const unsubscribe = jobEvents.subscribe(
      id,
      /** @param {any} payload */ (payload) => {
        stream.send('status', payload);
        if (payload.status === 'completed' || payload.status === 'failed') {
          stream.close();
        }
      }
    );

    request.raw.on('close', unsubscribe);
    return reply;
  });
}
