import { useCallback, useEffect, useState } from 'react';
import {
  AlertIcon,
  ArrowRightIcon,
  CheckIcon,
  ClockIcon,
  CreditCardIcon,
  DownloadIcon,
  InfoIcon,
  PlusIcon,
  ShieldIcon,
  WalletIcon,
  ZapIcon,
} from '../components/Icons.jsx';
import Modal from '../components/Modal.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { api } from '../lib/api.js';
import { formatDate, formatDateTime, formatNaira } from '../lib/format.js';
import usePageTitle from '../lib/usePageTitle.js';

const PRESETS = [5000, 10000, 25000, 50000, 100000];

const METHODS = [
  { id: 'card', label: 'Debit card', detail: 'Visa, Mastercard, Verve' },
  { id: 'transfer', label: 'Bank transfer', detail: 'Instant NGN transfer' },
  { id: 'ussd', label: 'USSD', detail: 'Pay from your phone' },
];

const FUNDING_STEPS = [
  'Choose an amount in Naira and continue to checkout.',
  'Paystack or Flutterwave confirms the payment to our server.',
  'Your wallet is credited instantly and you can render immediately.',
];

export default function Wallet() {
  usePageTitle('Wallet');
  const { user, setBalance } = useAuth();
  const [wallet, setWallet] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [amount, setAmount] = useState(10000);
  const [method, setMethod] = useState('card');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await api.wallet();
      setWallet(data);
      setBalance(data.balanceKobo);
    } catch (loadError) {
      setError(loadError.message);
    } finally {
      setLoading(false);
    }
  }, [setBalance]);

  useEffect(() => {
    load();
  }, [load]);

  const paymentsConnected = Boolean(wallet?.payments?.connected);
  const balanceKobo = wallet?.balanceKobo ?? user?.walletBalanceKobo ?? 0;
  const transactions = wallet?.transactions ?? [];

  function openFunding() {
    setModalOpen(true);
  }

  return (
    <section className="section wallet-page">
      <div className="container">
        <div className="page-head">
          <span className="eyebrow">Wallet</span>
          <h1>Naira balance & funding</h1>
          <p>Track your balance, review transactions and fund your studio account.</p>
        </div>

        {error && (
          <div className="alert alert-danger" role="alert">
            <AlertIcon width={18} height={18} />
            <span>{error}</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={load}>
              Try again
            </button>
          </div>
        )}

        <div className="wallet-grid">
          <div className="wallet-main">
            <article className="wallet-balance-card">
              <div className="wallet-balance-glow" aria-hidden="true" />
              <div className="wallet-balance-top">
                <span className="wallet-label">
                  <WalletIcon width={18} height={18} /> Available balance
                </span>
                <span className="badge badge-soft">NGN</span>
              </div>
              {loading ? (
                <span className="wallet-skeleton" />
              ) : (
                <strong className="wallet-amount">{formatNaira(balanceKobo, { decimals: 0 })}</strong>
              )}
              <p className="wallet-balance-meta">
                {formatNaira(balanceKobo)} · {user?.email}
              </p>
              <div className="wallet-actions">
                <button type="button" className="btn btn-primary" onClick={openFunding}>
                  <PlusIcon width={18} height={18} /> Fund wallet
                </button>
                <a href="#transactions" className="btn btn-secondary">
                  View transactions
                </a>
              </div>
              <div className="wallet-status">
                <span className={`status-dot ${paymentsConnected ? 'status-dot-live' : 'status-dot-pending'}`} />
                {paymentsConnected ? 'Payment provider connected' : 'Funding not connected yet'}
              </div>
            </article>

            <div className="wallet-info-grid">
              <article className="wallet-info-card">
                <span className="feature-icon">
                  <ZapIcon width={20} height={20} />
                </span>
                <h3>Pay per second</h3>
                <p>Wallet balance is only spent on rendered seconds. Estimates are shown before you generate.</p>
              </article>
              <article className="wallet-info-card">
                <span className="feature-icon">
                  <ShieldIcon width={20} height={20} />
                </span>
                <h3>Secure checkout</h3>
                <p>Payments will be processed by a licensed Nigerian provider — we never store card details.</p>
              </article>
            </div>
          </div>

          <aside className="wallet-side">
            <article className="wallet-info-card wallet-info-compact">
              <h3>How funding will work</h3>
              <ol className="wallet-steps">
                {FUNDING_STEPS.map((step, index) => (
                  <li key={step}>
                    <span>{index + 1}</span>
                    {step}
                  </li>
                ))}
              </ol>
            </article>

            <div className={`notice ${paymentsConnected ? 'notice-info' : 'notice-warning'}`}>
              <InfoIcon width={18} height={18} />
              <div>
                <strong>
                  {paymentsConnected ? 'Payments configured' : 'Paystack / Flutterwave not connected'}
                </strong>
                <p>
                  {wallet?.payments?.note ||
                    'No payment can be taken in this build. Your balance stays at ₦0.00 until a Nigerian payment provider is connected.'}
                </p>
              </div>
            </div>

            <article className="wallet-info-card wallet-info-compact">
              <h3>Top-up limits</h3>
              <dl className="mini-list">
                <div>
                  <dt>Minimum</dt>
                  <dd>{formatNaira(100000, { decimals: 0 })}</dd>
                </div>
                <div>
                  <dt>Maximum</dt>
                  <dd>{formatNaira(50000000, { decimals: 0 })}</dd>
                </div>
                <div>
                  <dt>Currency</dt>
                  <dd>NGN (₦)</dd>
                </div>
              </dl>
            </article>
          </aside>
        </div>

        <section className="tx-section" id="transactions">
          <div className="tx-head">
            <div>
              <h2>Transactions</h2>
              <p>Every top-up and render charge will appear here.</p>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={openFunding}>
              <PlusIcon width={16} height={16} /> Add funds
            </button>
          </div>

          {transactions.length === 0 ? (
            <div className="empty-inline empty-inline-lg">
              <WalletIcon width={22} height={22} />
              <div>
                <strong>No transactions yet</strong>
                <p>Your wallet history is empty. Funding will appear here once payments are connected.</p>
              </div>
            </div>
          ) : (
            <div className="tx-table-wrap">
              <table className="tx-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Description</th>
                    <th>Type</th>
                    <th className="tx-amount-col">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {transactions.map((tx) => (
                    <tr key={tx.id}>
                      <td data-label="Date">{formatDateTime(tx.createdAt)}</td>
                      <td data-label="Description">{tx.description || 'Wallet transaction'}</td>
                      <td data-label="Type">
                        <span className="tag">{tx.type || 'topup'}</span>
                      </td>
                      <td data-label="Amount" className="tx-amount-col">
                        <span className={tx.type === 'charge' ? 'amount-debit' : 'amount-credit'}>
                          {tx.type === 'charge' ? '−' : '+'}
                          {formatNaira(tx.amountKobo)}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title="Fund your wallet"
        description="Choose an amount in Naira. Checkout opens once a Nigerian payment provider is connected."
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setModalOpen(false)}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" disabled title="Payment provider not connected">
              <CreditCardIcon width={18} height={18} /> Pay {formatNaira(amount * 100, { decimals: 0 })}
            </button>
          </>
        }
      >
        <div className="field">
          <span className="label-text">Amount</span>
          <div className="amount-grid">
            {PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                className={`chip ${amount === preset ? 'is-active' : ''}`}
                onClick={() => setAmount(preset)}
              >
                {formatNaira(preset * 100, { decimals: 0 })}
              </button>
            ))}
          </div>
          <div className="input-wrap amount-input">
            <span className="input-prefix">₦</span>
            <input
              className="input"
              type="number"
              min={1000}
              max={500000}
              step={500}
              value={amount}
              onChange={(event) => {
                const value = Number(event.target.value);
                setAmount(Number.isFinite(value) ? value : 0);
              }}
              aria-label="Top-up amount in Naira"
            />
          </div>
          <span className="field-hint">Minimum ₦1,000 · maximum ₦500,000 per transaction</span>
        </div>

        <div className="field">
          <span className="label-text">Payment method</span>
          <div className="method-grid">
            {METHODS.map((option) => (
              <button
                key={option.id}
                type="button"
                className={`method-chip ${method === option.id ? 'is-active' : ''}`}
                onClick={() => setMethod(option.id)}
              >
                <CreditCardIcon width={18} height={18} />
                <span>
                  <strong>{option.label}</strong>
                  <em>{option.detail}</em>
                </span>
                {method === option.id && (
                  <span className="method-check">
                    <CheckIcon width={12} height={12} />
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>

        <div className="notice notice-warning">
          <AlertIcon width={18} height={18} />
          <div>
            <strong>Payments are not connected yet</strong>
            <p>
              This build cannot take money. The checkout button stays disabled until Paystack or
              Flutterwave credentials are configured on the server.
            </p>
          </div>
        </div>

        <p className="modal-fineprint">
          <ClockIcon width={14} height={14} /> Balances are stored in kobo and displayed in Naira.
          No card details are collected by this app.
        </p>
      </Modal>
    </section>
  );
}
