import type {
  AggregateReading,
  Collection,
  RecordReading,
} from "@sincpro/client-framework/react";
import { CollectionList, RecordForm } from "@sincpro/mobile/ui/records";

type Receipt = { id: string; paid_by: string };
declare const receipts: Collection<Receipt>;
declare const receipt: RecordReading<Receipt>;
declare const maybe: AggregateReading<Receipt>;
declare const close: () => void;

export const screens = [
  <CollectionList collection={receipts} key="list" onBack={close} search={false} />,
  <RecordForm key="form" onBack={close} record={receipt} trail={["r-1"]} />,
  // @ts-expect-error The list of a screen grows as it goes down: there is no other with all of them.
  <CollectionList collection={receipts} key="all" onSeeAll={close} />,
  // @ts-expect-error A screen is about one that is there.
  <RecordForm key="maybe" record={maybe} />,
  // @ts-expect-error What is drawn in its place is a part's.
  <RecordForm absent={null} key="absent" record={receipt} />,
];

export const parts = [
  <CollectionList collection={receipts} embedded key="list" onSeeAll={close} />,
  <RecordForm absent={null} embedded key="form" record={maybe} />,
  // @ts-expect-error A part of a screen has no way back of its own.
  <CollectionList collection={receipts} embedded key="back" onBack={close} />,
  // @ts-expect-error Nor a search.
  <CollectionList collection={receipts} embedded key="search" search={false} />,
  // @ts-expect-error The way back is the screen's it is in.
  <RecordForm embedded key="leave" onBack={close} record={receipt} />,
  // @ts-expect-error So are the ones it was opened among.
  <RecordForm embedded key="trail" record={receipt} trail={["r-1"]} />,
  <RecordForm
    embedded
    key="field"
    record={receipt}
    // @ts-expect-error Its fields are checked there too.
    sections={[{ id: "one", title: "Recibo", fields: ["payd_by"] }]}
  />,
];
