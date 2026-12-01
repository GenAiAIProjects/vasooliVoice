// Stripe payment links for reminders. Optional: without a key, reminders go out without a link.
//
// STRIPE_SECRET_KEY      : sk_test_... (test mode) or sk_live_...
// STRIPE_CURRENCY        : default "inr" (two-decimal: amounts are sent in paise)
// STRIPE_WEBHOOK_SECRET  : whsec_... to verify webhooks (optional; the app also polls Stripe every 30 s)
//
// One Payment Link per borrower per pending amount, limited to ONE completed payment.
// When the amount changes, the old link is switched off and a new one is created.

import Stripe from "stripe";
import { secret, setting } from "./env.js";

const KEY = secret("STRIPE_SECRET_KEY");
const enabled = /^sk_(test|live)_/.test(KEY);
const CURRENCY = setting("STRIPE_CURRENCY", "inr").toLowerCase();
const WEBHOOK_SECRET = secret("STRIPE_WEBHOOK_SECRET");
const stripe = enabled ? new Stripe(KEY, { maxNetworkRetries: 1, timeout: 20000 }) : null;

export const payments = {
  enabled,
  provider: enabled ? "stripe" : "none",
  testMode: KEY.startsWith("sk_test_"),
  currency: CURRENCY,
  webhookEnabled: enabled && !!WEBHOOK_SECRET,
  label: enabled ? `Stripe${KEY.startsWith("sk_test_") ? " (test mode)" : ""}` : "key not set (STRIPE_SECRET_KEY), reminders go without a payment link",

  /** Create a single-use Payment Link for `amount` (in rupees / major units). Returns { id, url }. */
  async createLink({ amount, borrowerName, businessName, bizId, borrowerId }) {
    if (!enabled) throw Object.assign(new Error("Stripe key not set"), { status: 400 });
    const unit = Math.round(Number(amount) * 100); // paise / cents
    if (unit < 50) throw new Error("Amount is below Stripe's minimum charge");
    const metadata = { app: "vasoolivoice", biz_id: bizId, borrower_id: borrowerId, amount: String(amount) };
    const link = await stripe.paymentLinks.create({
      line_items: [{
        quantity: 1,
        price_data: {
          currency: CURRENCY,
          unit_amount: unit,
          product_data: { name: `Payment to ${businessName}`.slice(0, 250), description: `Pending balance for ${borrowerName}`.slice(0, 250) },
        },
      }],
      metadata,
      payment_intent_data: { metadata, description: `${businessName}: payment from ${borrowerName}`.slice(0, 250) },
      restrictions: { completed_sessions: { limit: 1 } },
      inactive_message: `This payment link is no longer active. Please ask ${businessName} for a new one.`.slice(0, 500),
      after_completion: { type: "hosted_confirmation", hosted_confirmation: { custom_message: `Thank you! ${businessName} has been notified of your payment.`.slice(0, 500) } },
    });
    return { id: link.id, url: link.url };
  },

  /** Switch a link off (amount changed or debt settled). Best effort. */
  async deactivate(id) {
    if (!enabled || !id) return;
    await stripe.paymentLinks.update(id, { active: false }).catch((e) => console.warn("Stripe deactivate failed:", e.message));
  },

  /** Completed (paid) checkout sessions for a link. Returns [{ id, amount, currency, paid }]. */
  async completedPayments(linkId) {
    if (!enabled || !linkId) return [];
    const list = await stripe.checkout.sessions.list({ payment_link: linkId, status: "complete", limit: 10 });
    return list.data
      .filter((s) => s.payment_status === "paid" || s.payment_status === "no_payment_required")
      .map((s) => ({ id: s.id, amount: (s.amount_total || 0) / 100, currency: s.currency, metadata: s.metadata || {} }));
  },

  /** Verify and parse a webhook. Throws if the signature is wrong. */
  parseWebhook(rawBody, signature) {
    if (!this.webhookEnabled) throw Object.assign(new Error("Webhook secret not set"), { status: 400 });
    return stripe.webhooks.constructEvent(rawBody, signature, WEBHOOK_SECRET);
  },
};
