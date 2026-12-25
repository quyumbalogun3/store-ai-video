import { Link } from 'react-router-dom';
import Generator from '../components/Generator.jsx';
import {
  ArrowRightIcon,
  CheckIcon,
  ClockIcon,
  CreditCardIcon,
  FilmIcon,
  ImageIcon,
  LayersIcon,
  ShieldIcon,
  SparklesIcon,
  UploadIcon,
  WalletIcon,
  ZapIcon,
} from '../components/Icons.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { formatNaira } from '../lib/format.js';
import usePageTitle from '../lib/usePageTitle.js';

const STATS = [
  { value: '600s', label: 'Max video length' },
  { value: '10 min', label: 'Talking videos' },
  { value: 'Auto', label: 'Voice from script' },
  { value: '₦', label: 'Naira pricing' },
];

const STEPS = [
  {
    icon: UploadIcon,
    title: 'Upload your still',
    body: 'Start with a portrait, product shot or landscape. Images are optimised in your browser before upload.',
  },
  {
    icon: SparklesIcon,
    title: 'Direct the motion',
    body: 'Write or paste the script. Pick a voice, language and style, then generate the narration automatically.',
  },
  {
    icon: FilmIcon,
    title: 'Review & download',
    body: 'Every job is saved to your dashboard. Downloads unlock automatically once a render provider is connected.',
  },
];

const LIVE = [
  'Accounts with secure sessions',
  'Studio: upload image, script, voice, 10-minute limit',
  'Job history saved per account',
  'Naira wallet with transaction ledger',
  'Automatic voice synthesis workflow and cost estimates',
];

const PENDING = [
  'InfiniteTalk Fast rendering (WaveSpeed AI)',
  'Automatic voice synthesis (ElevenLabs)',
  'Naira funding via Paystack / Flutterwave',
  'Email verification and password reset',
];

export default function Home() {
  usePageTitle('AI image to video in Naira');
  const { catalog } = useAuth();
  const generator = catalog?.generator ?? {};
  const paymentsConnected = Boolean(catalog?.integrations?.payments?.connected);

  return (
    <>
      <section className="hero">
        <div className="hero-glow hero-glow-one" aria-hidden="true" />
        <div className="hero-glow hero-glow-two" aria-hidden="true" />
        <div className="container hero-inner">
          <span className="pill">
            <SparklesIcon width={14} height={14} />
            AI image-to-video studio · priced in Naira
          </span>
          <h1>
            Turn one photo into a <span className="gradient-text">cinematic video</span>.
          </h1>
          <p className="hero-sub">
            Upload a photo, write the script your presenter should say, and let the studio generate
            the voice and talking video automatically — up to ten minutes long. Built for Nigerian
            creators, brands and storytellers.
          </p>
          <div className="hero-actions">
            <a href="#studio" className="btn btn-primary btn-lg">
              Start creating <ArrowRightIcon width={18} height={18} />
            </a>
            <Link to="/register" className="btn btn-secondary btn-lg">
              Create free account
            </Link>
          </div>
          <dl className="hero-stats">
            {STATS.map((stat) => (
              <div key={stat.label}>
                <dt>{stat.value}</dt>
                <dd>{stat.label}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      <section className="section" id="studio">
        <div className="container">
          <div className="section-head section-head-tight">
            <span className="eyebrow">The studio</span>
            <h2>Your image, in motion</h2>
            <p>Upload an image, write the script, choose a voice, and generate the talking video.</p>
          </div>
          <Generator variant="hero" />
          <div className="studio-strip">
            <div>
              <ImageIcon width={18} height={18} />
              <span>Upload</span>
            </div>
            <i />
            <div>
              <SparklesIcon width={18} height={18} />
              <span>Prompt</span>
            </div>
            <i />
            <div>
              <LayersIcon width={18} height={18} />
              <span>Model</span>
            </div>
            <i />
            <div>
              <ClockIcon width={18} height={18} />
              <span>Duration</span>
            </div>
            <i />
            <div>
              <FilmIcon width={18} height={18} />
              <span>Preview</span>
            </div>
          </div>
        </div>
      </section>

      <section className="section" id="how-it-works">
        <div className="container">
          <div className="section-head">
            <span className="eyebrow">How it works</span>
            <h2>From still to story in three steps</h2>
            <p>No timeline editing, no plugins — a focused path from photo to finished clip.</p>
          </div>
          <div className="card-grid card-grid-3">
            {STEPS.map((step, index) => {
              const Icon = step.icon;
              return (
                <article className="feature-card" key={step.title}>
                  <div className="feature-card-top">
                    <span className="feature-icon">
                      <Icon width={22} height={22} />
                    </span>
                    <span className="step-number">0{index + 1}</span>
                  </div>
                  <h3>{step.title}</h3>
                  <p>{step.body}</p>
                </article>
              );
            })}
          </div>
        </div>
      </section>

      <section className="section" id="models">
        <div className="container">
          <div className="section-head">
            <span className="eyebrow">Model</span>
            <h2>One studio, one talking-video model</h2>
            <p>
              The AI Video Generator uses InfiniteTalk Fast from WaveSpeed AI. Upload a photo, let
              the studio generate the voice from your script, then render a lip-synced talking video
              of up to ten minutes.
            </p>
          </div>
          <div className="card-grid card-grid-3">
            <article className="model-tile">
              <div className="model-tile-head">
                <div>
                  <h3>{generator.modelName || 'InfiniteTalk Fast'}</h3>
                  <span className="model-vendor">{generator.providerName || 'WaveSpeed AI'}</span>
                </div>
                <span className="badge badge-soft">Only studio model</span>
              </div>
              <p>
                Turns your image plus generated narration into a talking video with synchronised lip
                movement, up to {generator.maxDurationSeconds || 600} seconds per generation.
              </p>
              <div className="model-tile-foot">
                <span className="model-rate">Per second billing</span>
                <span className="model-limit">up to {generator.maxDurationSeconds || 600}s</span>
              </div>
            </article>
          </div>
          <p className="section-note">
            <ClockIcon width={15} height={15} />
            The studio is not rendering yet until WaveSpeed AI and ElevenLabs credentials are added
            in Settings. The earlier five model cards stay stored with unchanged names, prices and
            durations, but are no longer offered in the AI Video Generator.
          </p>
        </div>
      </section>

      <section className="section" id="pricing">
        <div className="container">
          <div className="section-head">
            <span className="eyebrow">Pricing</span>
            <h2>Simple Naira pricing, per second</h2>
            <p>
              No subscriptions to start. Top up your wallet and pay for the seconds you render.
            </p>
          </div>

          <div className="card-grid card-grid-3">
            <article className="price-card">
              <span className="badge badge-soft">No subscription</span>
              <h3>Pay as you go</h3>
              <p className="price-value">
                ₦0<span>/month</span>
              </p>
              <p className="price-sub">Top up only when you need to render.</p>
              <ul className="check-list">
                <li>
                  <CheckIcon width={14} height={14} /> InfiniteTalk Fast talking videos
                </li>
                <li>
                  <CheckIcon width={14} height={14} /> Up to 10 minutes per video
                </li>
                <li>
                  <CheckIcon width={14} height={14} /> Automatic voice from your script
                </li>
                <li>
                  <CheckIcon width={14} height={14} /> Full job history
                </li>
              </ul>
              <Link to="/studio" className="btn btn-secondary btn-block">
                Open the studio
              </Link>
              <p className="price-foot">Voice and video priced per second in Naira</p>
            </article>

            <article className="price-card is-featured">
              <span className="badge badge-gradient">Most popular</span>
              <h3>Creator</h3>
              <p className="price-value">
                ₦25,000<span> top-up</span>
              </p>
              <p className="price-sub">For regular social and brand work.</p>
              <ul className="check-list">
                <li>
                  <CheckIcon width={14} height={14} /> Everything in pay as you go
                </li>
                <li>
                  <CheckIcon width={14} height={14} /> 5% bonus wallet credit
                  <span className="planned">planned</span>
                </li>
                <li>
                  <CheckIcon width={14} height={14} /> Priority render queue
                  <span className="planned">planned</span>
                </li>
                <li>
                  <CheckIcon width={14} height={14} /> 1080p exports
                  <span className="planned">planned</span>
                </li>
              </ul>
              <Link to="/wallet" className="btn btn-primary btn-block">
                Fund wallet
              </Link>
              <p className="price-foot">Minimum top-up ₦1,000</p>
            </article>

            <article className="price-card">
              <span className="badge badge-soft">Teams</span>
              <h3>Studio</h3>
              <p className="price-value">
                ₦100,000<span> top-up</span>
              </p>
              <p className="price-sub">For agencies producing at volume.</p>
              <ul className="check-list">
                <li>
                  <CheckIcon width={14} height={14} /> Everything in Creator
                </li>
                <li>
                  <CheckIcon width={14} height={14} /> 12% bonus wallet credit
                  <span className="planned">planned</span>
                </li>
                <li>
                  <CheckIcon width={14} height={14} /> Shared team workspace
                  <span className="planned">planned</span>
                </li>
                <li>
                  <CheckIcon width={14} height={14} /> 4K upscaling
                  <span className="planned">planned</span>
                </li>
              </ul>
              <Link to="/wallet" className="btn btn-secondary btn-block">
                Fund wallet
              </Link>
              <p className="price-foot">Volume rates available on request</p>
            </article>
          </div>

          <div className="notice notice-warning pricing-notice">
            <CreditCardIcon width={18} height={18} />
            <div>
              <strong>Wallet funding is not live yet</strong>
              <p>
                {paymentsConnected
                  ? 'Your payment provider is configured. Checkout opens from the wallet page.'
                  : 'No payment can be taken today. These rates are indicative until Paystack or Flutterwave is connected.'}
              </p>
            </div>
          </div>
        </div>
      </section>

      <section className="section" id="status">
        <div className="container">
          <div className="section-head">
            <span className="eyebrow">Build status</span>
            <h2>What works in this version</h2>
            <p>We would rather show you exactly what is live than fake a finished product.</p>
          </div>
          <div className="status-grid">
            <article className="status-card">
              <div className="status-card-head">
                <span className="status-dot status-dot-live" />
                <h3>Live today</h3>
              </div>
              <ul className="check-list">
                {LIVE.map((item) => (
                  <li key={item}>
                    <CheckIcon width={14} height={14} /> {item}
                  </li>
                ))}
              </ul>
            </article>
            <article className="status-card">
              <div className="status-card-head">
                <span className="status-dot status-dot-pending" />
                <h3>Waiting on integrations</h3>
              </div>
              <ul className="check-list check-list-pending">
                {PENDING.map((item) => (
                  <li key={item}>
                    <ClockIcon width={14} height={14} /> {item}
                  </li>
                ))}
              </ul>
              <p className="status-card-foot">
                Nothing is generated or charged until these are connected. Jobs you create now are
                stored as “awaiting provider”.
              </p>
            </article>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="container">
          <div className="cta-band">
            <div className="cta-band-glow" aria-hidden="true" />
            <div className="cta-band-content">
              <span className="eyebrow">Ready when you are</span>
              <h2>Give your best photo a second life.</h2>
              <p>Create an account, upload a still and direct your first clip in minutes.</p>
            </div>
            <div className="cta-band-actions">
              <Link to="/studio" className="btn btn-primary btn-lg">
                <ZapIcon width={18} height={18} /> Open the studio
              </Link>
              <Link to="/register" className="btn btn-secondary btn-lg">
                <ShieldIcon width={18} height={18} /> Create account
              </Link>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
