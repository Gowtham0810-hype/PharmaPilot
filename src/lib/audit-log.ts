interface DbAuditEvent {
  action: string;
  actor?: string | null;
  role?: string | null;
  store?: string | null;
  table: string;
  recordId?: string | null;
  details?: Record<string, string | number | boolean | null | undefined>;
}

/**
 * Emits a structured single-line IST audit log to server stdout (visible in Railway Deploy Logs)
 * whenever an operational record is created or mutated in PostgreSQL.
 */
export function logDbMutation(event: DbAuditEvent): void {
  const istNow = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date());

  const detailPairs = Object.entries(event.details ?? {})
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}=${typeof v === 'string' && v.includes(' ') ? JSON.stringify(v) : v}`)
    .join(' ');

  const parts = [
    `[DB_AUDIT] ${istNow} IST`,
    `ACTION=${event.action}`,
    event.actor ? `actor=${event.actor}${event.role ? `(${event.role})` : ''}` : null,
    event.store ? `store=${event.store}` : null,
    `target=${event.table}${event.recordId ? `:${event.recordId}` : ''}`,
    detailPairs || null,
  ].filter(Boolean);

  console.info(parts.join(' | '));
}
