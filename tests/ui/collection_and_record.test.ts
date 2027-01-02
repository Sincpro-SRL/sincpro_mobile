import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import {
  BoundedContext,
  Command,
  defineMeta,
  Feature,
  field,
} from "@sincpro/client-framework";
import {
  type Collection,
  GlobalContext,
  type ListSelection,
  type RecordReading,
  useCollection,
  useRecord,
  useSelection,
} from "@sincpro/client-framework/react";
import {
  defineCollection,
  defineRecord,
  installClientCopy,
  SPANISH_CLIENT_COPY_TU,
} from "@sincpro/client-framework/records";
import { sqliteDocuments } from "@sincpro/mobile/documents";
import { Entity } from "@sincpro/mobile/domain/entity";
import { metaOf } from "@sincpro/mobile/domain/reads";
import { AggregateNotFound, StaleAggregate } from "@sincpro/mobile/exceptions";
import {
  CommandGetEntity,
  CommandSearchEntities,
  commonBoundedContext,
} from "@sincpro/mobile/services";
import {
  type ListedRows,
  type RecordFormPath,
  useCollectionListing,
  useRecordForm,
} from "@sincpro/mobile/ui/records/hooks";
import { parseHTML } from "linkedom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

/**
 * The very collection and the very record a screen of the web is handed, over the tables of the phone:
 * what `CollectionList` and `RecordForm` draw, with nobody drawing it.
 */
const { window } = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
  window,
  document: window.document,
  IS_REACT_ACT_ENVIRONMENT: true,
});

/** The phone's own entity: its table, its versions and its methods. */
class Visit extends Entity {
  place = "";
  isDone = false;

  describe() {
    return `${this.place}${this.isDone ? " ✓" : ""}`;
  }
}

/** What the business does with one, on the phone's bounded context. */
class CommandCloseVisit extends Command<Visit> {
  constructor(
    readonly uuid: string,
    readonly version: number,
    readonly values: Partial<Visit>,
  ) {
    super();
  }
}
const visits = sqliteDocuments(Visit, "levels_visits", { changes: { model: "Visit" } });
const visitsBoundedContext = new BoundedContext("visits");
visitsBoundedContext.feature(CommandCloseVisit)(
  class CloseVisit extends Feature<CommandCloseVisit, Visit> {
    async execute({ uuid, version, values }: CommandCloseVisit) {
      const visit = await visits.get(uuid);
      if (!visit) throw new AggregateNotFound("The visit does not exist");
      if (visit.version !== version) throw new StaleAggregate("The visit changed");
      Object.assign(visit, values);
      await visits.save(visit);
      return visit;
    }
  },
);

/** The mapping: what each gesture is, among the use cases of the phone. Nothing is hidden in it. */
const visitCollection = defineCollection<Visit>({
  meta: metaOf(Visit),
  name: "Visit",
  order: "place",
  search: (asked, call) =>
    commonBoundedContext.execute(new CommandSearchEntities(Visit, asked), call),
});
const visitRecord = defineRecord({
  meta: metaOf(Visit),
  name: "Visit",
  get: (id, call) => commonBoundedContext.execute(new CommandGetEntity(Visit, id), call),
  save: ({ original, values }, call) =>
    visitsBoundedContext.execute(
      new CommandCloseVisit(original.uuid!, original.version!, values as Partial<Visit>),
      call,
    ),
  commands: {
    close: ({ uuid, version }: Visit, { place }: { place: string }, call) =>
      visitsBoundedContext.execute(
        new CommandCloseVisit(uuid, version, { isDone: true, place }),
        call,
      ),
  },
});

const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

/** A screen that draws nothing: what its hooks answer, and a gesture with what follows it. */
async function mount<T>(useScreen: () => T) {
  const root = createRoot(document.createElement("div"));
  const screen = {} as { now: T };
  function Screen() {
    screen.now = useScreen();
    return null;
  }
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  await act(async () => {
    root.render(createElement(GlobalContext, null, createElement(Screen)));
  });
  await settle();
  closing.push(() => act(async () => root.unmount()));
  return {
    now: () => screen.now,
    after: async (gesture: () => unknown) => {
      await act(async () => {
        await gesture();
      });
      await settle();
    },
  };
}

const places = (rows: readonly Visit[]) => rows.map((visit) => visit.describe());

test("a list of the phone draws the collection: it grows, it is searched, and what is chosen is kept", async () => {
  await visits.save(
    ["Bakery", "Market", "Shop", "Square", "Warehouse"].map((place) =>
      Visit.obj<Visit>({ place, name: place }),
    ),
  );
  const { now, after } = await mount(() => {
    const collection = useCollection(visitCollection, { paging: "more", pageSize: 2 });
    const selection = useSelection(collection);
    return { collection, listing: useCollectionListing(collection, selection) } as {
      collection: Collection<Visit>;
      selection: ListSelection<Visit>;
      listing: ListedRows<Visit, string>;
    };
  });
  // The phone's own instances, with their methods.
  assert.deepEqual(places(now().listing.rows), ["Bakery", "Market"]);
  assert.equal(now().listing.hasMore, true);

  await after(() => now().listing.more());
  assert.deepEqual(places(now().listing.rows), ["Bakery", "Market", "Shop", "Square"]);
  assert.deepEqual(
    now().listing.trail,
    now().listing.rows.map(({ uuid }) => uuid),
  );

  const [bakery, market] = now().listing.trail;
  await after(() => now().listing.selection.toggle(market));
  assert.deepEqual([...now().listing.selected], [market]);
  assert.equal(now().listing.selected.has(bakery), false);

  await after(() => now().collection.search("ware", { now: true }));
  assert.deepEqual(places(now().listing.rows), ["Warehouse"]);

  // Pulled down, the gesture waits for the answer; and a visit another screen stored is heard.
  await after(() => now().collection.search("", { now: true }));
  await after(() => visits.save(Visit.obj<Visit>({ place: "Airport", name: "Airport" })));
  assert.equal(places(now().listing.rows)[0], "Airport");
  let isLetGo = false;
  await after(async () => {
    await now().listing.reload();
    isLetGo = true;
  });
  assert.equal(isLetGo, true);
});

test("one that walks by pages is no list of a phone, and says so", async () => {
  await assert.rejects(
    mount(() => useCollectionListing(useCollection(visitCollection, { paging: "pages" }))),
    /A list of a phone grows: open Visit with \{ paging: "more" \}/,
  );
});

/** A record of the phone in its form, and where the person went. */
async function form(id: string, path: RecordFormPath<Visit> = {}) {
  return mount(() => {
    const record = useRecord(visitRecord, id);
    return { record, ...useRecordForm(record, path) } as {
      record: RecordReading<Visit>;
    } & ReturnType<typeof useRecordForm<Visit>>;
  });
}

test("the form stores by the phone's use case, and leaves once it is told what it became", async () => {
  const visit = Visit.obj<Visit>({ place: "Depot", name: "Depot" });
  await visits.save(visit);
  const told: string[] = [];
  const { now, after } = await form(visit.uuid, {
    onBack: () => told.push("left"),
    onSaved: (stored) => told.push(`v${stored.version} ${stored.describe()}`),
  });
  assert.equal(now().shown.status, "ready");
  assert.ok(now().shown.record instanceof Visit);
  assert.equal(now().shown.dirty, false);

  await after(() => now().gestures.change({ isDone: true }));
  assert.equal(now().shown.draft?.isDone, true);
  assert.equal(now().shown.dirty, true);

  // Going back with something typed asks; stored first, it leaves after it is stored.
  await after(() => now().gestures.leave?.());
  assert.equal(now().shown.asks, "leave");
  assert.deepEqual(told, []);
  await after(() => now().gestures.resolve("save"));
  assert.deepEqual(told, ["v2 Depot ✓", "left"]);
  assert.equal((await visits.get(visit.uuid))?.isDone, true);

  // Nothing typed, nothing asked.
  await after(() => now().gestures.leave?.());
  assert.deepEqual(told.slice(2), ["left"]);
});

test("what may be done with a visit is on it: the phone's use case, and the form reads what it left", async () => {
  const visit = Visit.obj<Visit>({ place: "Quay", name: "Quay" });
  await visits.save(visit);
  const { now, after } = await mount(() => {
    const record = useRecord(visitRecord, visit.uuid);
    return { record, ...useRecordForm(record) };
  });
  let closed: Visit | undefined;
  await after(async () => {
    closed = await now().record.commands.close.run({ place: "North quay" });
  });
  assert.equal(closed?.describe(), "North quay ✓");
  assert.equal(now().record.commands.close.busy, false);
  assert.equal(now().shown.record?.describe(), "North quay ✓");

  // Somebody stored it a moment before: the phone's own refusal, and theirs is read.
  const theirs = await visits.get(visit.uuid);
  theirs!.place = "Pier";
  await after(async () => {
    const { close } = now().record.commands;
    await visits.save(theirs!);
    await close.run({ place: "Quay" });
  });
  assert.ok(now().record.commands.close.error instanceof StaleAggregate);
  assert.equal(now().shown.record?.place, "Pier");
});

test("somebody stored it since: nothing is overwritten, and reading theirs asks before losing what was typed", async () => {
  const visit = Visit.obj<Visit>({ place: "Port", name: "Port" });
  await visits.save(visit);
  const { now, after } = await form(visit.uuid);
  await after(() => now().gestures.change({ place: "North port" }));
  const theirs = await visits.get(visit.uuid);
  theirs!.place = "South port";
  await after(() => visits.save(theirs!));

  await after(() => now().gestures.save());
  assert.equal(now().shown.conflict, true);
  assert.equal(now().shown.blocked, "El registro cambió. Recarga antes de guardar.");
  assert.equal((await visits.get(visit.uuid))?.place, "South port");

  await after(() => now().gestures.reload());
  assert.equal(now().shown.asks, "reload");
  await after(() => now().gestures.resolve("discard"));
  assert.equal(now().shown.draft?.place, "South port");
  assert.equal(now().shown.conflict, false);
  assert.equal(now().shown.dirty, false);
});

test("it is walked among the ones it was opened from, never past something typed without asking", async () => {
  const [first, second] = ["Farm", "Mill"].map((place) =>
    Visit.obj<Visit>({ place, name: place }),
  );
  await visits.save([first, second]);
  const opened: string[] = [];
  const { now, after } = await form(second.uuid, {
    trail: [first.uuid, second.uuid],
    onMove: (key) => opened.push(key),
  });
  assert.deepEqual(now().shown.place, { position: 2, total: 2 });
  await after(() => now().gestures.change({ place: "Old mill" }));
  await after(() => now().gestures.move?.(1));
  assert.equal(now().shown.asks, "leave");
  assert.deepEqual(opened, []);
  await after(() => now().gestures.cancel());
  assert.equal(now().shown.asks, undefined);
  assert.equal(now().shown.draft?.place, "Old mill");
  await after(() => now().gestures.move?.(1));
  await after(() => now().gestures.resolve("discard"));
  assert.deepEqual(opened, [first.uuid]);
});

test("one nobody has says what to do, in the words the application installed", async () => {
  installClientCopy(SPANISH_CLIENT_COPY_TU);
  const { now } = await form("nobody");
  installClientCopy({});
  assert.equal(now().shown.status, "failed");
  assert.equal(now().shown.why, "Puede que lo hayan eliminado, o el enlace es viejo.");
});

test("an object in hand is a record too: what is required of it is said, and one nobody stores is read", async () => {
  const meta = defineMeta({
    identity: "id",
    fields: {
      id: field.text({ readonly: true }),
      place: field.text({ label: "Lugar", required: true }),
    },
  });
  const stored: unknown[] = [];
  const written = await mount(() =>
    useRecordForm(
      useRecord(
        { id: "v-1", place: "Shop" },
        { meta, save: ({ values }) => stored.push(values) },
      ),
    ),
  );
  await written.after(() => written.now().gestures.change({ place: "" }));
  assert.equal(written.now().shown.blocked, "Falta: Lugar");
  await written.after(() => written.now().gestures.change({ place: "Depot" }));
  assert.equal(written.now().shown.blocked, undefined);
  await written.after(() => written.now().gestures.save());
  assert.equal(stored.length, 1);

  const read = await mount(() =>
    useRecordForm(useRecord({ id: "v-1", place: "Shop" }, { meta })),
  );
  assert.equal(read.now().shown.readonly, true);
  assert.equal(read.now().shown.dirty, false);
});
