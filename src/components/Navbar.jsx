import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { formatNaira, initials } from '../lib/format.js';
import {
  CloseIcon,
  GridIcon,
  LogOutIcon,
  MenuIcon,
  PlusIcon,
  WalletIcon,
} from './Icons.jsx';
import Logo from './Logo.jsx';

const LINKS = [
  { label: 'Home', to: '/', end: true },
  { label: 'Studio', to: '/studio' },
  { label: 'Advertising Maker', to: '/advertising' },
  { label: 'Full-Body Presenter', to: '/full-body-presenter' },
  { label: 'Models', to: '/#models' },
  { label: 'Pricing', to: '/#pricing' },
];

export default function Navbar() {
  const { user, logout } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    setMobileOpen(false);
    setMenuOpen(false);
  }, [location.pathname, location.hash]);

  useEffect(() => {
    function onPointerDown(event) {
      if (menuRef.current && !menuRef.current.contains(event.target)) setMenuOpen(false);
    }
    function onKeyDown(event) {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        setMobileOpen(false);
      }
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  async function handleSignOut() {
    await logout();
    navigate('/');
  }

  return (
    <header className="nav">
      <div className="container nav-inner">
        <Link to="/" className="brand" aria-label="Store AI Video home">
          <Logo />
          <span className="brand-text">
            Store<span className="brand-accent">AI</span>Video
          </span>
        </Link>

        <nav className="nav-links" aria-label="Primary">
          {LINKS.map((link) =>
            link.to.startsWith('/#') ? (
              <Link key={link.label} to={link.to} className="nav-link">
                {link.label}
              </Link>
            ) : (
              <NavLink
                key={link.label}
                to={link.to}
                end={link.end}
                className={({ isActive }) => `nav-link ${isActive ? 'is-active' : ''}`}
              >
                {link.label}
              </NavLink>
            ),
          )}
        </nav>

        <div className="nav-actions">
          {user ? (
            <>
              <Link to="/wallet" className="wallet-pill" title="Wallet balance">
                <WalletIcon width={16} height={16} />
                <span>{formatNaira(user.walletBalanceKobo, { decimals: 0 })}</span>
              </Link>
              <div className="user-menu" ref={menuRef}>
                <button
                  type="button"
                  className="avatar"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  onClick={() => setMenuOpen((open) => !open)}
                  title={user.name}
                >
                  {initials(user.name)}
                </button>
                {menuOpen && (
                  <div className="dropdown" role="menu">
                    <div className="dropdown-head">
                      <strong>{user.name}</strong>
                      <span>{user.email}</span>
                    </div>
                    <Link to="/dashboard" className="dropdown-item" role="menuitem">
                      <GridIcon width={16} height={16} /> Dashboard
                    </Link>
                    <Link to="/wallet" className="dropdown-item" role="menuitem">
                      <WalletIcon width={16} height={16} /> Wallet
                    </Link>
                    <Link to="/studio" className="dropdown-item" role="menuitem">
                      <PlusIcon width={16} height={16} /> New video
                    </Link>
                    <button
                      type="button"
                      className="dropdown-item dropdown-danger"
                      role="menuitem"
                      onClick={handleSignOut}
                    >
                      <LogOutIcon width={16} height={16} /> Sign out
                    </button>
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <Link to="/login" className="btn btn-ghost btn-sm nav-signin">
                Sign in
              </Link>
              <Link to="/register" className="btn btn-primary btn-sm">
                Get started
              </Link>
            </>
          )}
          <button
            type="button"
            className="nav-toggle"
            aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={mobileOpen}
            onClick={() => setMobileOpen((open) => !open)}
          >
            {mobileOpen ? <CloseIcon /> : <MenuIcon />}
          </button>
        </div>
      </div>

      {mobileOpen && (
        <div className="mobile-panel">
          <nav className="mobile-links" aria-label="Mobile">
            {LINKS.map((link) =>
              link.to.startsWith('/#') ? (
                <Link key={link.label} to={link.to} className="mobile-link">
                  {link.label}
                </Link>
              ) : (
                <NavLink
                  key={link.label}
                  to={link.to}
                  end={link.end}
                  className={({ isActive }) => `mobile-link ${isActive ? 'is-active' : ''}`}
                >
                  {link.label}
                </NavLink>
              ),
            )}
            {user ? (
              <>
                <Link to="/dashboard" className="mobile-link">
                  Dashboard
                </Link>
                <Link to="/wallet" className="mobile-link">
                  Wallet · {formatNaira(user.walletBalanceKobo, { decimals: 0 })}
                </Link>
                <button type="button" className="mobile-link mobile-signout" onClick={handleSignOut}>
                  Sign out
                </button>
              </>
            ) : (
              <div className="mobile-auth">
                <Link to="/login" className="btn btn-secondary btn-block">
                  Sign in
                </Link>
                <Link to="/register" className="btn btn-primary btn-block">
                  Create account
                </Link>
              </div>
            )}
          </nav>
        </div>
      )}
    </header>
  );
}
