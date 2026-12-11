import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import Generator from '../components/Generator.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import { ArrowRightIcon, FilmIcon, InfoIcon } from '../components/Icons.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { api } from '../lib/api.js';
import { formatDateTime } from '../lib/format.js';
import usePageTitle from '../lib/usePageTitle.js';

export default function Studio() {
  usePageTitle('Studio');
  const { user } = useAuth();
  const [recent, setRecent] = useState([]);

  const loadRecent = useCallback(async () => {
    if (!user) return;
    try {
      const data = await api.generations();
      setRecent(data.generations.slice(0, 3));
    } catch {
      /* dashboard shows the full error state */
    }
  }, [user]);

  useEffect(() => {
    loadRecent();
  }, [loadRecent]);

  return (
    <section className="section studio-page">
      <div className="studio-glow" aria-hidden="true" />
      <div className="container">
        <div className="page-head">
          <span className="eyebrow">Studio</span>
          <h1>Direct your next clip</h1>
          <p>
            Upload a still, describe the motion and choose a model. Every job is saved to your
            account with an honest status while rendering is being connected.
          </p>
        </div>

        <Generator variant="studio" onCreated={loadRecent} />

        {user ? (
          <div className="recent-block">
            <div className="recent-head">
              <h2>Recent jobs</h2>
              <Link to="/dashboard" className="link-inline">
                View all <ArrowRightIcon width={15} height={15} />
              </Link>
            </div>
            {recent.length === 0 ? (
              <div className="empty-inline">
                <FilmIcon width={20} height={20} />
                <p>No jobs yet. Your first generation will appear here.</p>
              </div>
            ) : (
              <ul className="recent-list">
                {recent.map((job) => (
                  <li key={job.id}>
                    <img src={job.thumbnail} alt="" />
                    <div>
                      <strong>{job.prompt}</strong>
                      <span>
                        {job.modelName} · {job.durationSeconds}s · {formatDateTime(job.createdAt)}
                      </span>
                    </div>
                    <StatusBadge status={job.status} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <div className="notice notice-info studio-signin">
            <InfoIcon width={18} height={18} />
            <div>
              <strong>Sign in to save your work</strong>
              <p>
                You can explore the studio as a guest. <Link to="/login?next=%2Fstudio">Sign in</Link>{' '}
                or <Link to="/register">create an account</Link> to keep your prompts, previews and
                job history.
              </p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
