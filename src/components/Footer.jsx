import { Link } from 'react-router-dom';
import Logo from './Logo.jsx';

export default function Footer() {
  const year = new Date().getFullYear();

  return (
    <footer className="footer">
      <div className="container footer-grid">
        <div className="footer-brand">
          <Link to="/" className="brand">
            <Logo size={30} />
            <span className="brand-text">
              Store<span className="brand-accent">AI</span>Video
            </span>
          </Link>
          <p>
            An AI image-to-video studio built for Nigerian creators, brands and storytellers.
            Upload a still, direct the motion, and publish in minutes.
          </p>
          <span className="footer-currency">Pricing and wallet balances in Nigerian Naira (₦)</span>
        </div>

        <div className="footer-col">
          <h4>Product</h4>
          <Link to="/studio">Studio</Link>
          <Link to="/#models">Models</Link>
          <Link to="/#pricing">Pricing</Link>
          <Link to="/dashboard">Dashboard</Link>
        </div>

        <div className="footer-col">
          <h4>Account</h4>
          <Link to="/login">Sign in</Link>
          <Link to="/register">Create account</Link>
          <Link to="/wallet">Wallet</Link>
          <Link to="/dashboard">Video history</Link>
        </div>

        <div className="footer-col">
          <h4>Build status</h4>
          <span className="footer-status">
            <i className="dot dot-live" /> Accounts &amp; job history live
          </span>
          <span className="footer-status">
            <i className="dot dot-pending" /> AI rendering pending
          </span>
          <span className="footer-status">
            <i className="dot dot-pending" /> Naira funding pending
          </span>
          <a href="mailto:hello@storeaivideo.com">hello@storeaivideo.com</a>
        </div>
      </div>

      <div className="container footer-bottom">
        <span>© {year} Store AI Video. All rights reserved.</span>
        <span className="footer-note">
          Video rendering and wallet funding are not connected yet — nothing is generated or charged.
        </span>
      </div>
    </footer>
  );
}
