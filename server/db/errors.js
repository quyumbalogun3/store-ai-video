/**
 * Database error types.
 *
 * Routes map these onto HTTP responses: an unreachable/misconfigured database is
 * a 503 with a message the operator can act on, never a silent fallback to the
 * temporary JSON file (that would quietly lose data).
 */

export class DbUnavailableError extends Error {
  constructor(message, { code = 'database_unavailable', hint = null, cause = null } = {}) {
    super(message);
    this.name = 'DbUnavailableError';
    this.code = code;
    this.hint = hint;
    this.status = 503;
    this.cause = cause;
  }
}

export class DbConflictError extends Error {
  constructor(message, { code = 'conflict', hint = null } = {}) {
    super(message);
    this.name = 'DbConflictError';
    this.code = code;
    this.hint = hint;
    this.status = 409;
  }
}

export const DB_REQUIRED_ENV = ['SUPABASE_DB_URL'];
