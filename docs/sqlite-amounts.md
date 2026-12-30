# Exact shift totals

An adapter chooses the scale for each ledger and currency. A sale of 10.50 BOB
at scale 2 stores 1050 units. Returns use negative units. Round in the business
module before storage if the ledger requires it. Changing scale requires a migration.

```sql
CREATE TABLE lines (
  shift INTEGER NOT NULL,
  currency TEXT NOT NULL,
  scale INTEGER NOT NULL CHECK(scale BETWEEN 0 AND 18),
  units INTEGER NOT NULL CHECK(typeof(units) = 'integer')
);
CREATE INDEX by_shift ON lines(shift, currency, scale);
```

```ts
import { Money } from "@sincpro/client-framework";
import {
  readAmount,
  sql,
  storeAmount,
  sumUnits,
  type StoredAmount,
} from "@sincpro/mobile/domain/database";
import { DBCursor } from "@sincpro/mobile/infrastructure/database";

const { currency, scale, units } = storeAmount(new Money("10.50", "BOB"), 2);
await DBCursor.mutateDatabase(
  "INSERT INTO lines VALUES (?, ?, ?, ?)",
  7,
  currency,
  scale,
  units,
);
const totals = sql`SELECT currency, scale, ${sumUnits("units")} AS units
  FROM lines WHERE shift = ${7} GROUP BY currency, scale`;
const rows = await DBCursor.getAllAsync<StoredAmount>(totals.text, ...totals.params);
const amounts = rows.map(readAmount);
```

Bind units as text to an INTEGER column with the check above. When reading one row,
select `CAST(units AS TEXT) AS units` to preserve digits across the JS bridge.
Both stored units and intermediate integer sums must fit signed 64 bits. SQLite
raises on integer overflow. Avoid REAL columns and floating point aggregates.
An ungrouped empty sum returns zero. An empty grouped query returns no groups.
