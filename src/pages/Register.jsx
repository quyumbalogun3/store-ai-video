import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import AuthShell from '../components/AuthShell.jsx';
import { AlertIcon, CheckIcon, EyeIcon, EyeOffIcon } from '../components/Icons.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import usePageTitle from '../lib/usePageTitle.js';

const RULES = [
  { test: (value) => value.length >= 8, label: 'At least 8 characters' },
  { test: (value) => /[A-Za-z]/.test(value), label: 'Contains a letter' },
  { test: (value) => /\d/.test(value), label: 'Contains a number' },
];

export default function Register() {
  usePageTitle('Create account');
  const { register, user } = useAuth();
  const { notify } = useToast();
  const navigate = useNavigate();

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (user) navigate('/dashboard', { replace: true });
  }, [user, navigate]);

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');

    if (name.trim().length < 2) {
      setError('Enter your full name.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim())) {
      setError('Enter a valid email address.');
      return;
    }
    if (password.length < 8) {
      setError('Use a password with at least 8 characters.');
      return;
    }
    if (password !== confirm) {
      setError('Those passwords do not match.');
      return;
    }

    setBusy(true);
    try {
      const account = await register(name.trim(), email.trim(), password);
      notify(`Account created — welcome, ${account.name.split(' ')[0]}`, 'success');
      navigate('/dashboard', { replace: true });
    } catch (registerError) {
      setError(registerError.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell
      title="Create your account"
      subtitle="Start directing AI video from your photos. No card needed today."
      footer={
        <p>
          Already have an account? <Link to="/login">Sign in</Link>
        </p>
      }
    >
      <form className="auth-form" onSubmit={handleSubmit} noValidate>
        {error && (
          <div className="alert alert-danger" role="alert">
            <AlertIcon width={18} height={18} />
            <span>{error}</span>
          </div>
        )}

        <div className="field">
          <label htmlFor="register-name">Full name</label>
          <input
            id="register-name"
            className="input"
            type="text"
            autoComplete="name"
            placeholder="Ada Obi"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
          />
        </div>

        <div className="field">
          <label htmlFor="register-email">Email address</label>
          <input
            id="register-email"
            className="input"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />
        </div>

        <div className="field">
          <label htmlFor="register-password">Password</label>
          <div className="input-wrap">
            <input
              id="register-password"
              className="input"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              placeholder="Create a password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
            <button
              type="button"
              className="password-toggle"
              onClick={() => setShowPassword((visible) => !visible)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
            >
              {showPassword ? <EyeOffIcon width={18} height={18} /> : <EyeIcon width={18} height={18} />}
            </button>
          </div>
          <ul className="rule-list">
            {RULES.map((rule) => {
              const met = rule.test(password);
              return (
                <li key={rule.label} className={met ? 'is-met' : ''}>
                  <CheckIcon width={13} height={13} /> {rule.label}
                </li>
              );
            })}
          </ul>
        </div>

        <div className="field">
          <label htmlFor="register-confirm">Confirm password</label>
          <input
            id="register-confirm"
            className="input"
            type={showPassword ? 'text' : 'password'}
            autoComplete="new-password"
            placeholder="Repeat your password"
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            required
          />
          {confirm && confirm !== password && (
            <span className="field-error">Passwords do not match yet.</span>
          )}
        </div>

        <button type="submit" className="btn btn-primary btn-block btn-lg" disabled={busy}>
          {busy ? (
            <>
              <span className="spinner" /> Creating account…
            </>
          ) : (
            'Create account'
          )}
        </button>

        <p className="auth-legal">
          Accounts are stored on this app’s server. Email verification and password reset are not
          connected yet, so keep your password safe.
        </p>
      </form>
    </AuthShell>
  );
}
