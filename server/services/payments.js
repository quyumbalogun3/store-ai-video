/**
 * Nigerian payment provider adapter (Paystack / Flutterwave).
 *
 * Wallet balances are stored in kobo (integers) so Naira amounts stay exact.
 *
 * To connect real funding:
 *   1. Add PAYSTACK_SECRET_KEY and PAYSTACK_PUBLIC_KEY in
 *      Settings -> Environment variables (test keys first).
 *   2. Implement initiateTopUp() to create a Paystack transaction and return
 *      its authorization_url.
 *   3. Add POST /api/webhooks/paystack that verifies the x-paystack-signature
 *      HMAC and credits the wallet inside a transaction.
 *
 * Until then the app reports payments as disconnected and never credits a
 * balance or claims a payment succeeded.
 */

export class PaymentNotConnectedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PaymentNotConnectedError';
    this.code = 'payments_not_connected';
  }
}

export function paymentStatus() {
  const secretKey = (process.env.PAYSTACK_SECRET_KEY || '').trim();
  const publicKey = (process.env.PAYSTACK_PUBLIC_KEY || '').trim();
  return {
    name: 'Paystack',
    connected: Boolean(secretKey && publicKey),
    requiredEnv: ['PAYSTACK_PUBLIC_KEY', 'PAYSTACK_SECRET_KEY'],
    note: 'Card, transfer and USSD funding is not connected yet. No payment can be started from this build.',
  };
}

export async function initiateTopUp() {
  throw new PaymentNotConnectedError(
    'Naira wallet funding is not connected yet. Add your Paystack keys to enable checkout — no payment was attempted.',
  );
}
