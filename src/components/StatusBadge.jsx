import { statusLabel, statusTone } from '../lib/format.js';

export default function StatusBadge({ status, className = '' }) {
  return (
    <span className={`badge badge-${statusTone(status)} ${className}`.trim()}>
      <i className="dot" />
      {statusLabel(status)}
    </span>
  );
}
