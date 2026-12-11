import { Link } from 'react-router-dom';
import { CheckIcon } from './Icons.jsx';
import Logo from './Logo.jsx';

const HIGHLIGHTS = [
  'Upload a photo and direct the camera motion',
  'Five frontier video models in one studio',
  'Jobs, previews and downloads in your dashboard',
  'Wallet and pricing in Nigerian Naira',
];

export default function AuthShell({ title, subtitle, children, footer }) {
  return (
    <section className="auth-page">
      <div className="auth-glow" aria-hidden="true" />
      <div className="container auth-grid">
        <aside className="auth-aside">
          <Link to="/" className="brand">
            <Logo size={32} />
            <span className="brand-text">
              Store<span className="brand-accent">AI</span>Video
            </span>
          </Link>
          <h1>
            From a still image to a <span className="gradient-text">moving story</span>.
          </h1>
          <p className="auth-aside-sub">
            Store AI Video gives Nigerian creators a single, professional studio for AI
            image-to-video work — with clear Naira pricing.
          </p>
          <ul className="auth-highlights">
            {HIGHLIGHTS.map((item) => (
              <li key={item}>
                <span className="tick">
                  <CheckIcon width={13} height={13} />
                </span>
                {item}
              </li>
            ))}
          </ul>
          <div className="auth-aside-card">
            <span className="badge badge-warning">
              <i className="dot" /> Integration in progress
            </span>
            <p>
              Accounts and job history are live. AI rendering and Naira wallet funding will switch
              on once their providers are connected — nothing is generated or charged before then.
            </p>
          </div>
        </aside>

        <div className="auth-card">
          <div className="auth-card-head">
            <h2>{title}</h2>
            <p>{subtitle}</p>
          </div>
          {children}
          {footer && <div className="auth-card-foot">{footer}</div>}
        </div>
      </div>
    </section>
  );
}
