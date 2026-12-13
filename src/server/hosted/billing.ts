import { fromMinorUnits, isPlanId, passName, planById, PLANS, type PlanId, type PlanOffer } from '../../shared/plans.ts';
import type { PlansConfig } from '../config.ts';
import { AppError } from '../errors.ts';
import type { Account, AccountStore, PassRecord } from './accounts.ts';
import { WebhookRejected, type PaymentProvider, type PaymentRecord, type WebhookEvent } from './dodo.ts';

/*
 * Passes on a hosted server: what people may do without one, what they have,
 * buying one online, and adding the pass a payment bought. There is no free
 * trial: without a pass, people can read, edit, download and delete what they
 * already have, and nothing new is sent to the AI service.
 */

/** Where Dodo Payments sends webhooks: the one public API route that isn't for a browser. */
export const WEBHOOK_PATH = '/api/billing/webhook';

/** Work already under way when a pass ends may finish for this long; nothing new starts. */
export const PASS_GRACE_MS = 60 * 60_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Requests that start AI work, or fetch a job posting for it. */
const NEEDS_PASS: RegExp[] = [
  /^\/api\/profile\/resume(-text)?$/,
  /^\/api\/profile\/versions\/[^/]+\/analyze$/,
  /^\/api\/jobs\/retrieve$/,
  /^\/api\/fittings$/,
  /^\/api\/fittings\/[^/]+\/(rematch|retry|generate)$/,
  /^\/api\/applications\/[^/]+\/screen$/,
];

export const needsPass = (method: string, path: string): boolean => method === 'POST' && NEEDS_PASS.some((re) => re.test(path));

/** Payment states that won't become a payment; anything else but "succeeded" may still. */
const FAILED = new Set(['failed', 'cancelled']);

export function passRequired(hadOne: boolean): AppError {
  return new AppError('PASS_REQUIRED', hadOne ? 'Your pass has ended.' : 'This needs a pass.', {
    status: 402,
    action: hadOne ? 'Choose a new one on the Plans page. Everything you made stays here to read, edit and download.' : 'Choose one on the Plans page.',
  });
}

/** A person's pass, as every screen shows it. */
export interface PassState {
  /** This server sells passes: without one, nothing new is measured or tailored. */
  required: boolean;
  active: boolean;
  /** When access ends, or ended; null if there has never been a pass. */
  until: string | null;
  /** The pass running now. */
  current: { plan: string; name: string; endsAt: string } | null;
}

/** One pass on the plans page. */
export interface PassView {
  id: string;
  name: string;
  days: number;
  addedAt: string;
  startsAt: string | null;
  endsAt: string | null;
  /** Paid online, or added by the people who run the service. */
  source: 'payment' | 'admin';
  /** In the currency's main unit. */
  paid: { amount: number; currency: string } | null;
  /** "withdrawn": ended early by the people who run the service. */
  status: 'running' | 'queued' | 'ended' | 'refunded' | 'withdrawn';
}

export interface BillingView {
  pass: PassState;
  plans: PlanOffer[];
  /** Newest first. */
  passes: PassView[];
  /** Online payment, when it is set up. */
  payments: { provider: string; test: boolean } | null;
  contact: string | null;
  dailyAiCalls: number;
}

/** What the page someone returns to from checkout learns about their payment. */
export type ConfirmResult = { state: 'granted'; pass: PassState } | { state: 'pending' } | { state: 'failed' };

type Outcome = { state: 'granted'; userId: string } | { state: 'pending' | 'failed' | 'unknown' | 'unmatched' | 'orphaned' };

function toView(p: PassRecord, now: number): PassView {
  const status: PassView['status'] = p.revokedAt
    ? p.revokedReason === 'refunded'
      ? 'refunded'
      : 'withdrawn'
    : Date.parse(p.endsAt!) <= now
      ? 'ended'
      : Date.parse(p.startsAt!) > now
        ? 'queued'
        : 'running';
  return {
    id: p.id,
    name: passName(p.plan, p.days),
    days: p.days,
    addedAt: p.createdAt,
    startsAt: p.startsAt,
    endsAt: p.endsAt,
    source: p.source,
    paid: p.amount !== null && p.currency ? { amount: fromMinorUnits(p.amount, p.currency), currency: p.currency } : null,
    status,
  };
}

export class Billing {
  private readonly accounts: AccountStore;
  private readonly plans: PlansConfig;
  private readonly provider: PaymentProvider | null;
  private readonly origin: string;
  private readonly dailyAiCalls: number;
  private readonly log: Pick<Console, 'warn' | 'info'>;

  constructor(opts: { accounts: AccountStore; plans: PlansConfig; provider: PaymentProvider | null; publicOrigin: string; dailyAiCalls: number; log: Pick<Console, 'warn' | 'info'> }) {
    this.accounts = opts.accounts;
    this.plans = opts.plans;
    this.provider = opts.plans.dodo ? opts.provider : null;
    this.origin = opts.publicOrigin;
    this.dailyAiCalls = opts.dailyAiCalls;
    this.log = opts.log;
  }

  get required(): boolean {
    return this.plans.required;
  }

  /** The payment service, when online payment is set up. */
  get payments(): PaymentProvider | null {
    return this.provider;
  }

  get contact(): string | null {
    return this.plans.contact;
  }

  offers(): PlanOffer[] {
    return PLANS.map((p) => ({ ...p, price: this.plans.prices[p.id], currency: this.plans.currency }));
  }

  state(userId: string): PassState {
    const a = this.accounts.access(userId);
    return {
      required: this.required,
      active: a.active,
      until: a.until,
      current: a.current ? { plan: a.current.plan, name: passName(a.current.plan, a.current.days), endsAt: a.current.endsAt! } : null,
    };
  }

  /** Refuse work that needs a pass. `graceMs` lets work that started while it ran finish. */
  requirePass(userId: string, graceMs = 0): void {
    if (!this.required || this.accounts.hasAccess(userId, graceMs)) return;
    throw passRequired(this.accounts.access(userId).until !== null);
  }

  view(account: Account): BillingView {
    const now = Date.now();
    return {
      pass: this.state(account.id),
      plans: this.offers(),
      passes: this.accounts
        .passes(account.id)
        .map((p) => toView(p, now))
        .reverse(),
      payments: this.provider ? { provider: this.provider.name, test: this.provider.test } : null,
      contact: this.plans.contact,
      dailyAiCalls: this.dailyAiCalls,
    };
  }

  /** A checkout page for one pass, on the payment service. Its session is kept to match the payment to the account later. */
  async checkout(account: Account, plan: PlanId): Promise<{ url: string }> {
    const dodo = this.plans.dodo;
    if (!this.provider || !dodo) {
      throw new AppError('PAYMENTS_NOT_OPEN', 'Online payment isn’t open yet.', {
        status: 409,
        action: this.plans.contact ? `To buy a pass, write to ${this.plans.contact}.` : 'Ask the people who run this service how to buy a pass.',
      });
    }
    const session = await this.provider.createCheckout({
      productId: dodo.products[plan],
      email: account.email,
      // The payment service adds ?payment_id=…&status=…, and the page there confirms the payment.
      returnUrl: `${this.origin}/plans/return`,
      cancelUrl: `${this.origin}/plans`,
      metadata: { account_id: account.id, plan },
    });
    this.accounts.recordCheckout(session.sessionId, account.id, plan);
    return { url: session.url };
  }

  /** Someone back from checkout confirms their own payment, so their pass shows without waiting for the webhook. */
  async confirmFor(account: Account, paymentId: string): Promise<ConfirmResult> {
    const outcome = await this.confirm(paymentId, account.id);
    if (outcome.state === 'granted') return { state: 'granted', pass: this.state(account.id) };
    if (outcome.state === 'pending' || outcome.state === 'failed') return { state: outcome.state };
    throw new AppError('NOT_FOUND', 'That payment wasn’t found.', {
      status: 404,
      action: this.plans.contact ? `If you paid, write to ${this.plans.contact} with your receipt.` : 'If you paid, ask the people who run this service, with your receipt.',
    });
  }

  /**
   * Add the pass a payment bought, once, going by the payment service's own
   * record of it: the checkout session this server started names the account
   * and plan, and the product paid for must be that plan's. With `onlyFor`,
   * nobody learns anything about another person's payment.
   */
  private async confirm(paymentId: string, onlyFor?: string): Promise<Outcome> {
    const known = this.accounts.passForPayment(paymentId);
    if (known) return !onlyFor || known.userId === onlyFor ? { state: 'granted', userId: known.userId } : { state: 'unmatched' };
    if (!this.provider) return { state: 'unknown' };
    const payment = await this.provider.getPayment(paymentId);
    if (!payment) return { state: 'unknown' };
    const match = this.match(payment);
    if (!match || (onlyFor !== undefined && match.userId !== onlyFor)) return { state: 'unmatched' };
    if (payment.status !== 'succeeded') return { state: payment.status && FAILED.has(payment.status) ? 'failed' : 'pending' };
    if (!this.accounts.byId(match.userId)) return { state: 'orphaned' };
    const plan = planById(match.plan)!;
    const { created } = this.accounts.grantPass(match.userId, {
      plan: plan.id,
      days: plan.days,
      source: 'payment',
      paymentId: payment.paymentId,
      amount: payment.amount,
      currency: payment.currency,
    });
    if (created) this.log.info(`Pass added: ${plan.name}, paid with ${payment.paymentId}.`);
    return { state: 'granted', userId: match.userId };
  }

  private match(payment: PaymentRecord): { userId: string; plan: PlanId } | null {
    const dodo = this.plans.dodo;
    if (!dodo) return null;
    // The session this server recorded is the authority; the metadata it put on the session is used only if the session was forgotten.
    const session = payment.checkoutSessionId ? this.accounts.checkout(payment.checkoutSessionId) : null;
    const userId = session?.userId ?? payment.metadata.account_id;
    const plan = session?.plan ?? payment.metadata.plan;
    if (typeof userId !== 'string' || !UUID.test(userId) || !isPlanId(plan)) return null;
    // What was paid for must be that plan's own product.
    if (!payment.productIds.includes(dodo.products[plan])) return null;
    return { userId, plan };
  }

  /** A webhook from the payment service; returns the status to answer with. Anything but 2xx makes it try again later. */
  async webhook(headers: Record<string, string | string[] | undefined>, body: Buffer): Promise<number> {
    if (!this.provider) return 404;
    let event: WebhookEvent;
    try {
      event = this.provider.verifyWebhook(headers, body);
    } catch (err) {
      if (!(err instanceof WebhookRejected)) throw err;
      this.log.warn(`A webhook was refused: ${err.message}.`);
      return 401;
    }
    const paymentId = typeof event.data.payment_id === 'string' ? event.data.payment_id : null;
    if (!paymentId) return 200;
    if (event.type === 'payment.succeeded') {
      // If the payment service can't be asked, this throws, the answer is 5xx, and the webhook comes again.
      const outcome = await this.confirm(paymentId);
      if (outcome.state === 'unknown' || outcome.state === 'unmatched') {
        this.log.warn(`Payment ${paymentId} doesn't match a checkout this server started, so no pass was added. Look it up in Dodo Payments.`);
      } else if (outcome.state === 'orphaned') {
        this.log.warn(`Payment ${paymentId} was for an account that has since been deleted, so no pass was added. Refund it in Dodo Payments if it should be.`);
      }
      return 200;
    }
    if (event.type === 'refund.succeeded') {
      if (event.data.is_partial === false) {
        if (this.accounts.revokePaymentPass(paymentId, 'refunded')) this.log.info(`Pass taken back: payment ${paymentId} was refunded.`);
      } else if (this.accounts.passForPayment(paymentId)) {
        this.log.warn(`Payment ${paymentId} was partly refunded, or the refund didn't say, so its pass was kept. End it with the admin command if it shouldn't be.`);
      }
      return 200;
    }
    if (event.type.startsWith('dispute.') && this.accounts.passForPayment(paymentId)) {
      this.log.warn(`Payment ${paymentId} is disputed (${event.type}). Its pass is unchanged; end it with the admin command if the dispute is lost.`);
    }
    return 200;
  }
}
