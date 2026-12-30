// backend/src/config/env.js

/**
 * @param {string} name
 * @param {string} [fallback]
 * @returns {string}
 */
function required(name, fallback) {
  const value = process.env[name] ?? fallback;
  if (value === undefined || value === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

/**
 * @param {string} name
 * @param {number} fallback
 * @returns {number}
 */
function integer(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed)) {
    throw new Error(`Environment variable ${name} must be an integer`);
  }
  return parsed;
}

/**
 * Comma-separated list, or the fallback when unset.
 *
 * @param {string} name
 * @param {string[]} fallback
 * @returns {string[]}
 */
function list(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return raw.split(',').map((item) => item.trim()).filter(Boolean);
}

/**
 * @returns {any}
 */
export function loadConfig() {
  // 20261230 ** RG #production_unless_told_otherwise
  // A missing NODE_ENV used to mean development: known credentials and a payment provider
  // that always says yes. dev.env is what npm run dev and npm test load to opt out.
  const isProduction = !['development', 'test'].includes(process.env.NODE_ENV ?? '');

  return {
    isProduction,
    host: process.env.HOST ?? '0.0.0.0',
    port: integer('PORT', 3000),
    databasePath: process.env.DATABASE_PATH ?? './data/inkless.db',
    publicBaseUrl: process.env.PUBLIC_BASE_URL ?? 'http://localhost:5173',
    // 20260831 ** RG #cors_required_in_production
    // admin.user/admin.password/hardwareToken already fail loud when missing in production;
    // this fell back to '*' silently instead, which defeats the point of having it at all.
    corsOrigin: required('CORS_ORIGIN', isProduction ? undefined : '*'),

    // 20260831 ** RG #forgeable_client_ip
    // Which hops may be believed when they say who the caller is. Was 'trust everyone',
    // which handed request.ip straight to whoever wrote X-Forwarded-For. Private ranges
    // cover the nginx and cloudflared containers; anything arriving from a public
    // address is the last hop we stop at. Accepts proxy-addr names or CIDRs.
    trustedProxies: list('TRUSTED_PROXIES', ['loopback', 'uniquelocal']),

    admin: {
      user: required('ADMIN_USER', isProduction ? undefined : 'admin'),
      password: required('ADMIN_PASSWORD', isProduction ? undefined : 'inkless-dev')
    },

    // Shared secret for the RPi node. It never crosses the tunnel, only the LAN.
    hardwareToken: required('HARDWARE_TOKEN', isProduction ? undefined : 'inkless-dev-hardware'),

    // 20260831 ++ RG #hardware_channel_is_not_for_everyone
    // Addresses allowed to reach /internal at all, on top of the token. The home LAN is
    // flat, so "has the token" would otherwise mean every ESP32, tablet and guest phone
    // in the house is one leaked .env away from the print queue. Empty means no address
    // check, which is what development and the e2e stack need.
    hardwareAllowedIps: list('HARDWARE_ALLOWED_IPS', []),

    moderation: {
      // Queue depth at which the pending backlog is handed to the model.
      llmThreshold: integer('MODERATION_LLM_THRESHOLD', 50),
      llmBatchSize: integer('MODERATION_LLM_BATCH_SIZE', 100),
      // ollama | openai | none
      llmProvider: process.env.MODERATION_LLM_PROVIDER ?? 'none',
      llmModel: process.env.MODERATION_LLM_MODEL ?? 'llama3.2:3b',
      // Ollama's native API lives at the host root; anything OpenAI-compatible wants
      // the /v1 prefix included here.
      llmBaseUrl: process.env.MODERATION_LLM_BASE_URL ?? 'http://127.0.0.1:11434',
      llmApiKey: process.env.MODERATION_LLM_API_KEY ?? ''
    },

    rateLimit: {
      submissionsPerHour: integer('RATE_LIMIT_SUBMISSIONS_PER_HOUR', 3),
      printsPerHour: integer('RATE_LIMIT_PRINTS_PER_HOUR', 10)
    },

    payments: {
      // stripe | paypal | kofi | fake. Decides which provider RequestPrint uses to
      // open a *new* checkout; every provider below with credentials present still
      // gets its webhook route mounted regardless, so a late callback from whichever
      // provider was active before a switch still resolves. See composition.js.
      provider: process.env.PAYMENT_PROVIDER ?? 'fake',
      stripeSecretKey: process.env.STRIPE_SECRET_KEY ?? '',
      stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET ?? '',
      // Documentation of what is registered in the Stripe dashboard; Stripe's test/live
      // mode is decided by which secret key is configured, so neither is read by code.
      stripeWebhookEndpoint: process.env.STRIPE_WEBHOOK_ENDPOINT ?? '',
      stripeWebhookId: process.env.STRIPE_WEBHOOK_ID ?? '',
      stripeEnvironment: process.env.STRIPE_ENVIRONMENT ?? 'live',
      paypalClientId: process.env.PAYPAL_CLIENT_ID ?? '',
      paypalClientSecret: process.env.PAYPAL_CLIENT_SECRET ?? '',
      paypalWebhookId: process.env.PAYPAL_WEBHOOK_ID ?? '',
      paypalEnvironment: process.env.PAYPAL_ENVIRONMENT ?? 'live',
      // Documentation of what is registered in the PayPal dashboard; not read by code.
      paypalWebhookEndpoint: process.env.PAYPAL_WEBHOOK_ENDPOINT ?? '',
      // The verification_token Ko-fi echoes on every callback — see KofiPaymentAdapter.
      kofiWebhookSecret: process.env.KOFI_WEBHOOK_SECRET ?? '',
      // Documentation of what is registered in the Ko-fi dashboard; not read by code.
      kofiWebhookEndpoint: process.env.KOFI_WEBHOOK_ENDPOINT ?? '',
      // The creator's public Ko-fi page, e.g. https://ko-fi.com/your-page — required to
      // open a Ko-fi checkout at all, since there is no API to ask for a session url.
      kofiPageUrl: process.env.KOFI_PAGE_URL ?? ''
    }
  };
}
