import { Link } from 'react-router-dom';
import { ArrowRightIcon, FilmIcon } from '../components/Icons.jsx';
import usePageTitle from '../lib/usePageTitle.js';

export default function NotFound() {
  usePageTitle('Page not found');

  return (
    <section className="section notfound">
      <div className="notfound-glow" aria-hidden="true" />
      <div className="container notfound-inner">
        <span className="notfound-code">404</span>
        <h1>This scene was not rendered</h1>
        <p>The page you are looking for does not exist or has moved.</p>
        <div className="hero-actions">
          <Link to="/" className="btn btn-primary btn-lg">
            Back home <ArrowRightIcon width={18} height={18} />
          </Link>
          <Link to="/studio" className="btn btn-secondary btn-lg">
            <FilmIcon width={18} height={18} /> Open the studio
          </Link>
        </div>
      </div>
    </section>
  );
}
