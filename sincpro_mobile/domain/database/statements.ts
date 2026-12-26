import type { CompiledCriteria } from "./criteria_sql";
import type { SqlParam, SqlStatement } from "./sql";

/** The statement that reads `compiled` from `from`: a table, or a statement `aliased`. */
export function selectStatement(
  compiled: CompiledCriteria,
  from: string | SqlStatement,
  selected = "*",
): SqlStatement {
  const source = typeof from === "string" ? { text: from, params: [] } : from;
  const params: SqlParam[] = [...source.params, ...compiled.params];
  let text = `SELECT ${selected} FROM ${source.text}`;
  if (compiled.whereSql) text += ` WHERE ${compiled.whereSql}`;
  if (compiled.orderSql) text += ` ORDER BY ${compiled.orderSql}`;
  if (compiled.limit !== undefined) {
    text += " LIMIT ?";
    params.push(compiled.limit);
  } else if (compiled.offset > 0) {
    text += " LIMIT -1";
  }
  if (compiled.offset > 0) {
    text += " OFFSET ?";
    params.push(compiled.offset);
  }
  return { text, params };
}

/**
 * The statement that counts what `compiled` filters, its order and page aside; it stops at
 * `ceiling` rows when given. It answers one row, `total`.
 */
export function countStatement(
  compiled: CompiledCriteria,
  from: string | SqlStatement,
  ceiling?: number,
): SqlStatement {
  const source = typeof from === "string" ? { text: from, params: [] } : from;
  const params: SqlParam[] = [...source.params, ...compiled.params];
  let counted = `SELECT 1 FROM ${source.text}`;
  if (compiled.whereSql) counted += ` WHERE ${compiled.whereSql}`;
  if (ceiling !== undefined) {
    counted += " LIMIT ?";
    params.push(ceiling);
  }
  return { text: `SELECT COUNT(*) AS total FROM (${counted})`, params };
}
