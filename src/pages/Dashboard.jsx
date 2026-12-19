import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertIcon,
  ArrowRightIcon,
  ClockIcon,
  DownloadIcon,
  FilmIcon,
  InfoIcon,
  PlusIcon,
  SparklesIcon,
  WalletIcon,
} from '../components/Icons.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { api } from '../lib/api.js';
import { formatDateTime, formatNaira, initials } from '../lib/format.js';
import usePageTitle from '../lib/usePageTitle.js';

const FILTERS = [
  { id: 'all', label: 'All jobs' },
  { id: 'pending', label: 'Awaiting render' },
  { id: 'ready', label: 'Ready' },
];

export default function Dashboard() {
  usePageTitle('Dashboard');
  const { user } = useAuth();
  const [jobs, setJobs] = useState([]);
  const [integration, setIntegration] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('all');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await api.generations();
      setJobs(data.generations);
      setIntegration(data.integration);
    } catch (loadError) {
      setError(loadError.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const stats = useMemo(() => {
    const ready = jobs.filter((job) => job.status === 'completed');
    const seconds = jobs.reduce((total, job) => total + (job.durationSeconds || 0), 0);
    return {
      total: jobs.length,
      ready: ready.length,
      seconds,
      spentKobo: jobs.reduce((total, job) => total + (job.estimatedCostKobo || 0), 0),
    };
  }, [jobs]);

  const visible = useMemo(() => {
    if (filter === 'pending') return jobs.filter((job) => job.status !== 'completed');
    if (filter === 'ready') return jobs.filter((job) => job.status === 'completed');
    return jobs;
  }, [jobs, filter]);

  return (
    <section className="section dash-page">
      <div className="container">
        <div className="dash-head">
          <div className="dash-greeting">
            <span className="avatar avatar-lg">{initials(user?.name)}</span>
            <div>
              <span className="eyebrow">Dashboard</span>
              <h1>Welcome back, {user?.name?.split(' ')[0]}</h1>
              <p>Your generations, previews and downloads in one place.</p>
            </div>
          </div>
          <div className="dash-head-actions">
            <Link to="/wallet" className="btn btn-secondary">
              <WalletIcon width={18} height={18} />
              {formatNaira(user?.walletBalanceKobo ?? 0, { decimals: 0 })}
            </Link>
            <Link to="/studio" className="btn btn-secondary">
              <PlusIcon width={18} height={18} /> New video
            </Link>
            <Link to="/advertising" className="btn btn-primary">
              <SparklesIcon width={18} height={18} /> AI Advertising Maker
            </Link>
          </div>
        </div>

        <section className="ad-dash-card" aria-labelledby="ad-dash-title">
          <span className="ad-dash-icon">
            <SparklesIcon width={24} height={24} />
          </span>
          <div className="ad-dash-copy">
            <span className="eyebrow">New · AI Advertising Maker</span>
            <h2 id="ad-dash-title">Create a talking-avatar advert</h2>
            <p>
              Upload an avatar photo and a product photo, describe the advert and write the script.
              The avatar presents the product with synchronized lip movement through HeyGen.
            </p>
          </div>
          <Link to="/advertising" className="btn btn-primary">
            Open Advertising Maker
            <ArrowRightIcon width={16} height={16} />
          </Link>
        </section>

        <div className="stat-grid">
          <article className="stat-card">
            <span className="stat-icon">
              <FilmIcon width={20} height={20} />
            </span>
            <div>
              <strong className="stat-value">{stats.total}</strong>
              <span className="stat-label">Total jobs</span>
            </div>
          </article>
          <article className="stat-card">
            <span className="stat-icon">
              <SparklesIcon width={20} height={20} />
            </span>
            <div>
              <strong className="stat-value">{stats.ready}</strong>
              <span className="stat-label">Rendered videos</span>
            </div>
          </article>
          <article className="stat-card">
            <span className="stat-icon">
              <ClockIcon width={20} height={20} />
            </span>
            <div>
              <strong className="stat-value">{stats.seconds}s</strong>
              <span className="stat-label">Seconds directed</span>
            </div>
          </article>
          <article className="stat-card">
            <span className="stat-icon">
              <WalletIcon width={20} height={20} />
            </span>
            <div>
              <strong className="stat-value">{formatNaira(stats.spentKobo, { decimals: 0 })}</strong>
              <span className="stat-label">Estimated spend</span>
            </div>
          </article>
        </div>

        {integration && !integration.connected && (
          <div className="notice notice-warning integration-banner">
            <InfoIcon width={18} height={18} />
            <div>
              <strong>AI video rendering is not connected yet</strong>
              <p>
                {integration.note} Your jobs are stored safely as “awaiting provider” and no wallet
                balance has been charged.
              </p>
            </div>
          </div>
        )}

        <div className="dash-toolbar">
          <div className="tabs" role="tablist" aria-label="Filter jobs">
            {FILTERS.map((option) => (
              <button
                key={option.id}
                type="button"
                role="tab"
                aria-selected={filter === option.id}
                className={`tab ${filter === option.id ? 'is-active' : ''}`}
                onClick={() => setFilter(option.id)}
              >
                {option.label}
              </button>
            ))}
          </div>
          <span className="field-hint">{visible.length} shown</span>
        </div>

        {loading ? (
          <div className="dash-loading">
            <span className="spinner spinner-lg" />
            <p>Loading your jobs…</p>
          </div>
        ) : error ? (
          <div className="alert alert-danger" role="alert">
            <AlertIcon width={18} height={18} />
            <span>{error}</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={load}>
              Try again
            </button>
          </div>
        ) : visible.length === 0 ? (
          <div className="dash-empty">
            <span className="dash-empty-icon">
              <FilmIcon width={26} height={26} />
            </span>
            <h2>{jobs.length === 0 ? 'No videos yet' : 'Nothing in this filter'}</h2>
            <p>
              {jobs.length === 0
                ? 'Upload a photo in the studio and direct your first clip. Jobs appear here instantly.'
                : 'Try a different filter to see your other jobs.'}
            </p>
            <Link to="/studio" className="btn btn-primary">
              <PlusIcon width={18} height={18} /> Create your first video
            </Link>
          </div>
        ) : (
          <div className="dash-grid">
            {visible.map((job) => (
              <article className="video-card" key={job.id}>
                <div className="video-thumb">
                  {job.thumbnail ? (
                    <img src={job.thumbnail} alt={`Source frame for ${job.modelName}`} />
                  ) : (
                    <div className="video-thumb-placeholder">
                      <FilmIcon width={24} height={24} />
                    </div>
                  )}
                  <span className="video-thumb-badge">
                    <StatusBadge status={job.status} />
                  </span>
                  <span className="video-thumb-duration">{job.durationSeconds}s</span>
                </div>
                <div className="video-card-body">
                  <div className="video-card-top">
                    <h3>{job.modelName}</h3>
                    <span className="video-date">{formatDateTime(job.createdAt)}</span>
                  </div>
                  <p className="video-prompt">{job.prompt}</p>
                  <div className="video-tags">
                    <span className="tag">{job.aspectRatio}</span>
                    <span className="tag">{formatNaira(job.estimatedCostKobo, { decimals: 0 })}</span>
                    <span className="tag">#{job.id.slice(0, 6)}</span>
                  </div>
                  {job.message && <p className="video-note">{job.message}</p>}
                  <div className="video-actions">
                    {job.videoUrl ? (
                      <a
                        className="btn btn-secondary btn-sm"
                        href={`/api/generations/${job.id}/download`}
                        download
                      >
                        <DownloadIcon width={16} height={16} /> Download
                      </a>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled
                          title="Rendering is not connected yet, so there is no file to download."
                        >
                          <DownloadIcon width={16} height={16} /> Download
                        </button>
                        <span className="file-pending">File pending</span>
                      </>
                    )}
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
