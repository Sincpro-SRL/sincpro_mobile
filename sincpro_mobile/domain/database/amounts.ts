import { Decimal, Money } from "@sincpro/client-framework";
import { DomainValidationError } from "@sincpro/mobile/exceptions";

import { identifier, sql, type SqlStatement } from "./sql";

/** Store units as decimal text bound to a checked INTEGER column. SQLite converts
 * the digits directly, without passing through a floating-point JS binding. */
export interface StoredAmount {
  units: string;
  scale: number;
  currency: string;
}

const minimum = -(1n << 63n);
const maximum = (1n << 63n) - 1n;

function checkScale(scale: number) {
  if (!Number.isInteger(scale) || scale < 0 || scale > 18)
    throw new DomainValidationError("Expected a fixed scale between 0 and 18");
}

function checkedUnits(units: bigint) {
  if (units < minimum || units > maximum)
    throw new DomainValidationError("Amount exceeds SQLite INTEGER range");
  return units.toString();
}

export function storeAmount(value: Money, scale: number): StoredAmount {
  checkScale(scale);
  const original = new Decimal(value.amount);
  const scaled = original.rounded(scale);
  if (!original.equals(scaled))
    throw new DomainValidationError("Round the amount before storage");
  if (!value.currency.trim()) throw new DomainValidationError("Missing currency");
  return { units: checkedUnits(scaled.units), scale, currency: value.currency };
}

/** Read CAST(units AS TEXT) or a grouped integer sum. Reject numeric bridge results. */
export function readAmount({ units, scale, currency }: StoredAmount): Money {
  checkScale(scale);
  if (typeof units !== "string" || !/^-?(?:0|[1-9][0-9]{0,18})$/.test(units))
    throw new DomainValidationError("Expected integer units as text");
  if (typeof currency !== "string" || !currency.trim())
    throw new DomainValidationError("Missing currency");
  const exact = checkedUnits(BigInt(units));
  return new Money(new Decimal(exact + "e-" + scale).rounded(scale), currency);
}

/** Group by currency and scale. SQLite signals overflow before returning a total. */
export function sumUnits(column: string): SqlStatement {
  return sql`CAST(COALESCE(SUM(${identifier(column)}), 0) AS TEXT)`;
}
