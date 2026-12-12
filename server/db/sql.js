/**
 * Tiny SQL builders for the internal column lists only.
 *
 * Column names always come from the mappers (never from a request), and values
 * are always bound as parameters.
 */

export function insertSql(table, values) {
  const keys = Object.keys(values);
  const placeholders = keys.map((_, index) => `$${index + 1}`);
  return {
    text: `insert into ${table} (${keys.join(', ')}) values (${placeholders.join(', ')}) returning *`,
    params: keys.map((key) => values[key]),
  };
}

export function updateSql(table, values, where, { returning = '*' } = {}) {
  const keys = Object.keys(values);
  const assignments = keys.map((key, index) => `${key} = $${index + 1}`);
  const whereKeys = Object.keys(where);
  const clauses = whereKeys.map((key, index) => `${key} = $${keys.length + index + 1}`);
  return {
    text: `update ${table} set ${assignments.join(', ')} where ${clauses.join(' and ')} returning ${returning}`,
    params: [...keys.map((key) => values[key]), ...whereKeys.map((key) => where[key])],
  };
}

export function selectSql(table, where, { order = null, limit = null, columns = '*' } = {}) {
  const keys = Object.keys(where);
  const clauses = keys.map((key, index) => `${key} = $${index + 1}`);
  let text = `select ${columns} from ${table}`;
  if (clauses.length) text += ` where ${clauses.join(' and ')}`;
  if (order) text += ` order by ${order}`;
  if (limit) text += ` limit $${keys.length + 1}`;
  const params = [...keys.map((key) => where[key])];
  if (limit) params.push(limit);
  return { text, params };
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
