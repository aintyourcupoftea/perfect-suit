import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { redactSecrets } from '../ai/redact.ts';
import { AppError } from '../errors.ts';

/*
 * Dodo Payments (docs.dodopayments.com): the merchant of record that sells
 * passes, so it collects the payment and the buyer's sales tax or VAT. The
 * app uses three things, over its REST API with the operator's key:
 *
 *   POST /checkouts            a hosted checkout page for one product
 *   GET  /payments/{id}        the payment as Dodo records it
 *   webhooks                   signed notices (Standard Webhooks) of payments and refunds
 *
 * A webhook only says that something happened: the payment itself is read
 * back from the API before a pass is added, so what counts is Dodo's own
 * record, never what a request claims.
 */

const BASE = { test: 'https://test.dodopayments.com', live: 'https://live.dodopayments.com' } as const;
/** Webhooks older or newer than this are refused, so a captured one can't be replayed later. */
const WEBHOOK_TOLERANCE_S = 5 * 60;
const TIMEOUT_MS = 20_000;
const PAYMENT_ID = /^[A-Za-z0-9_-]{1,100}$/;

/** The parts of a payment the app needs. */
export interface PaymentRecord {
  paymentId: string;
  /** "succeeded" once paid; other values while it is processing, or after it failed. */
  status: string | null;
  /** The checkout session it was paid through. */
  checkoutSessionId: string | null;
  productIds: string[];
  /** In the currency's smallest unit (cents for USD). */
  amount: number | null;
  currency: string | null;
  metadata: Record<string, unknown>;
}

export interface WebhookEvent {
  id: string;
  type: string;
  data: Record<string, unknown>;
}

/** What the billing code needs from a payment service. */
export interface PaymentProvider {
  readonly name: string;
  /** Test mode: test cards, no real money. */
  readonly test: boolean;
  createCheckout(req: { productId: string; email: string; returnUrl: string; cancelUrl: string; metadata: Record<string, string> }): Promise<{ sessionId: string; url: string }>;
  /** The payment as the service records it, or null if it has none by that id. */
  getPayment(paymentId: string): Promise<PaymentRecord | null>;
  /** Check a webhook's signature and age, then read it. Throws WebhookRejected. */
  verifyWebhook(headers: Record<string, string | string[] | undefined>, body: Buffer): WebhookEvent;
}

export class WebhookRejected extends Error {}

/** What people see when the payment service can't be used; the server log says why. */
export const paymentsUnavailable = (): AppError =>
  new AppError('PAYMENTS_UNAVAILABLE', 'The payment service isn’t answering right now.', { status: 502, action: 'Try again in a few minutes.', retryable: true });

const CheckoutResponse = z.object({ session_id: z.string().min(1).max(200), checkout_url: z.string().max(2000).nullable().optional() });

const PaymentResponse = z.object({
  payment_id: z.string().min(1).max(100),
  status: z.string().max(60).nullable().optional(),
  checkout_session_id: z.string().max(200).nullable().optional(),
  product_cart: z.array(z.object({ product_id: z.string().max(100) }).passthrough()).nullable().optional(),
  total_amount: z.number().int().nullable().optional(),
  currency: z.string().max(10).nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
});

const WebhookBody = z.object({ type: z.string().min(1).max(100), data: z.record(z.string(), z.unknown()) });

export class DodoPayments implements PaymentProvider {
  readonly name = 'Dodo Payments';
  readonly test: boolean;
  private readonly base: string;
  private readonly apiKey: () => string;
  private readonly webhookKey: Buffer;
  private readonly fetchImpl: typeof fetch;
  private readonly log: Pick<Console, 'warn'>;

  constructor(opts: { mode: 'test' | 'live'; apiKey: () => string; webhookKey: Buffer; fetch?: typeof fetch; log: Pick<Console, 'warn'> }) {
    this.test = opts.mode === 'test';
    this.base = BASE[opts.mode];
    this.apiKey = opts.apiKey;
    this.webhookKey = opts.webhookKey;
    this.fetchImpl = opts.fetch ?? fetch;
    this.log = opts.log;
  }

  private async call(method: 'GET' | 'POST', path: string, what: string, body?: unknown): Promise<{ status: number; json: unknown }> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.apiKey()}`,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      this.log.warn(`Dodo Payments couldn't be reached to ${what}: ${redactSecrets((err as Error).message, [this.apiKey()])}`);
      throw paymentsUnavailable();
    }
    const text = await res.text().catch(() => '');
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (res.status >= 400 && res.status !== 404) {
      const hint =
        res.status === 401 || res.status === 403
          ? ' Check PERFECT_SUIT_DODO_API_KEY, and that PERFECT_SUIT_DODO_MODE (test or live) is the mode the key was made in.'
          : res.status === 422 && what === 'create a checkout'
            ? ' Check that the PERFECT_SUIT_DODO_PRODUCT_* ids are one-time products in this mode.'
            : '';
      this.log.warn(`Dodo Payments refused to ${what} (${res.status}): ${redactSecrets(text.slice(0, 300), [this.apiKey()])}.${hint}`);
    }
    return { status: res.status, json };
  }

  async createCheckout(req: { productId: string; email: string; returnUrl: string; cancelUrl: string; metadata: Record<string, string> }): Promise<{ sessionId: string; url: string }> {
    const res = await this.call('POST', '/checkouts', 'create a checkout', {
      product_cart: [{ product_id: req.productId, quantity: 1 }],
      customer: { email: req.email },
      return_url: req.returnUrl,
      cancel_url: req.cancelUrl,
      metadata: req.metadata,
    });
    if (res.status < 200 || res.status >= 300) throw paymentsUnavailable();
    const parsed = CheckoutResponse.safeParse(res.json);
    const url = parsed.success ? parsed.data.checkout_url : null;
    if (!parsed.success || !url || !url.startsWith('https://')) {
      this.log.warn('Dodo Payments answered a checkout request without a checkout page address.');
      throw paymentsUnavailable();
    }
    return { sessionId: parsed.data.session_id, url };
  }

  async getPayment(paymentId: string): Promise<PaymentRecord | null> {
    if (!PAYMENT_ID.test(paymentId)) return null;
    const res = await this.call('GET', `/payments/${encodeURIComponent(paymentId)}`, 'read a payment');
    // An id Dodo doesn't know (or one it refuses to look up) is no payment.
    if (res.status === 404 || res.status === 400 || res.status === 422) return null;
    if (res.status !== 200) throw paymentsUnavailable();
    const parsed = PaymentResponse.safeParse(res.json);
    if (!parsed.success) {
      this.log.warn(`Dodo Payments answered with a payment in an unexpected shape: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}`);
      throw paymentsUnavailable();
    }
    const p = parsed.data;
    return {
      paymentId: p.payment_id,
      status: p.status ?? null,
      checkoutSessionId: p.checkout_session_id ?? null,
      productIds: (p.product_cart ?? []).map((item) => item.product_id),
      amount: p.total_amount ?? null,
      currency: p.currency ? p.currency.toUpperCase() : null,
      metadata: p.metadata ?? {},
    };
  }

  /**
   * Standard Webhooks: the signature is a base64 HMAC-SHA256, keyed with the
   * endpoint's secret, of "{webhook-id}.{webhook-timestamp}.{raw body}". The
   * header may list several ("v1,<sig> v1,<sig>") while a secret is rotated.
   */
  verifyWebhook(headers: Record<string, string | string[] | undefined>, body: Buffer): WebhookEvent {
    const header = (name: string): string | undefined => {
      const value = headers[name];
      return Array.isArray(value) ? value[0] : value;
    };
    const id = header('webhook-id');
    const timestamp = header('webhook-timestamp');
    const signatures = header('webhook-signature');
    if (!id || !timestamp || !signatures) throw new WebhookRejected('it has no webhook-id, webhook-timestamp or webhook-signature header');
    if (!/^\d{1,12}$/.test(timestamp)) throw new WebhookRejected('its timestamp is not a number of seconds');
    if (Math.abs(Date.now() / 1000 - Number(timestamp)) > WEBHOOK_TOLERANCE_S) throw new WebhookRejected('its timestamp is more than five minutes from now (check the server clock)');
    const expected = createHmac('sha256', this.webhookKey).update(`${id}.${timestamp}.`).update(body).digest();
    const valid = signatures.split(' ').some((entry) => {
      const [version, value] = entry.split(',', 2);
      if (version !== 'v1' || !value) return false;
      const given = Buffer.from(value, 'base64');
      return given.length === expected.length && timingSafeEqual(given, expected);
    });
    if (!valid) throw new WebhookRejected('its signature does not match (check PERFECT_SUIT_DODO_WEBHOOK_SECRET)');
    let parsed: z.infer<typeof WebhookBody>;
    try {
      parsed = WebhookBody.parse(JSON.parse(body.toString('utf8')));
    } catch {
      throw new WebhookRejected('its body is not a webhook event');
    }
    return { id, type: parsed.type, data: parsed.data };
  }
}
