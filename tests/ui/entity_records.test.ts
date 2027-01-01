import assert from "node:assert/strict";
import test from "node:test";

import { entity, type RecordOf, records } from "@sincpro/client-framework";
import {
  GlobalContext,
  type Listing,
  type RecordReading,
  useListing,
  useRecord,
} from "@sincpro/client-framework/react";
import { DocumentRecords, sqliteDocuments } from "@sincpro/mobile/documents";
import { Entity } from "@sincpro/mobile/domain/entity";
import { metaOf } from "@sincpro/mobile/domain/reads";
import { parseHTML } from "linkedom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

const { window } = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
  window,
  document: window.document,
  IS_REACT_ACT_ENVIRONMENT: true,
});

class Visit extends Entity {
  place = "";
  isDone = false;

  describe() {
    return `${this.place}${this.isDone ? " ✓" : ""}`;
  }
}
const visitEntity = entity<Visit>("routes:visit", { model: "Visit", meta: metaOf(Visit) });

test("the list and the record of the web read and write a table of the phone", async () => {
  const visits = sqliteDocuments(Visit, "hook_visits", { changes: { model: "Visit" } });
  const shop = Visit.obj<Visit>({ place: "Shop" });
  await visits.save([shop, Visit.obj<Visit>({ place: "Warehouse" })]);
  const routeVisits = records(visitEntity, new DocumentRecords(visits));

  let listing!: Listing<RecordOf<typeof routeVisits>>;
  let visit!: RecordReading<RecordOf<typeof routeVisits>>;
  function Screen() {
    listing = useListing(routeVisits, { criteria: { order: [{ field: "place" }] } });
    visit = useRecord(routeVisits, shop.uuid);
    return null;
  }
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  const root = createRoot(document.createElement("div"));
  await act(async () => {
    root.render(createElement(GlobalContext, null, createElement(Screen)));
  });
  await settle();

  assert.deepEqual(
    listing.rows.map((row) => row.describe()),
    ["Shop", "Warehouse"],
  );
  assert.ok(visit.record instanceof Visit);

  await act(async () => visit.edit.set("isDone", true));
  await act(async () => {
    await visit.edit.save();
  });
  await settle();
  assert.equal((await visits.get(shop.uuid))?.isDone, true);
  assert.equal(listing.rows[0].describe(), "Shop ✓", "the list heard it");

  // What a cron or a synchronization stores with the repository reaches the screen too.
  await act(async () => {
    await visits.save(Visit.obj<Visit>({ place: "Airport" }));
  });
  await settle();
  assert.deepEqual(
    listing.rows.map((row) => row.place),
    ["Airport", "Shop", "Warehouse"],
  );
  await act(async () => root.unmount());
});
