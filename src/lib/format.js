export function formatNaira(kobo, options = {}) {
  const { decimals = 2 } = options;
  const naira = (Number(kobo) || 0) / 100;
  return `₦${naira.toLocaleString('en-NG', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

export function formatNairaShort(kobo) {
  const naira = (Number(kobo) || 0) / 100;
  if (naira >= 1_000_000) return `₦${(naira / 1_000_000).toFixed(1)}m`;
  if (naira >= 10_000) return `₦${Math.round(naira / 1_000)}k`;
  return formatNaira(kobo, { decimals: 0 });
}

export function formatDate(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-NG', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export function formatDateTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return `${formatDate(iso)} · ${date.toLocaleTimeString('en-NG', {
    hour: '2-digit',
    minute: '2-digit',
  })}`;
}

export function initials(name = '') {
  return (
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() || '')
      .join('') || 'U'
  );
}

const STATUS_LABELS = {
  awaiting_provider: 'Awaiting provider',
  queued: 'Queued',
  rendering: 'Rendering',
  processing: 'Rendering',
  completed: 'Ready',
  failed: 'Failed',
};

export function statusLabel(status) {
  return STATUS_LABELS[status] || 'Pending';
}

export function statusTone(status) {
  if (status === 'completed') return 'success';
  if (status === 'failed') return 'danger';
  if (status === 'queued' || status === 'rendering' || status === 'processing') return 'info';
  return 'warning';
}
