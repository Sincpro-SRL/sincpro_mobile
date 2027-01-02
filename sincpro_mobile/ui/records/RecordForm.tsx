import type { RecordReading } from "@sincpro/client-framework/react";
import {
  fieldLabelOf,
  type FieldName,
  formOf,
  nameHeldBy,
} from "@sincpro/client-framework/records";
import { nameOf } from "@sincpro/criteria";
import { type ReactNode, useMemo } from "react";

import { type RecordFormPath, useRecordForm } from "./hooks";
import { RecordField } from "./RecordField";
import { type RecordFields, RecordView, type RecordViewProps } from "./RecordView";
import type { RecordSection } from "./sections";

/** A part of a form: its fields by their names, or drawn by the screen. */
export interface RecordFormSection<T extends object> extends Omit<RecordSection, "fields"> {
  /** Its fields. What is refused of them is said in it. */
  fields?: readonly FieldName<T>[];
  /** How it is drawn. Without it, its `fields` in their order, each by its structure. */
  render?: (fields: RecordFields<T, T, FieldName<T>>) => ReactNode;
}

export interface RecordFormProps<T extends object>
  extends RecordFormPath<T>, Pick<RecordViewProps<T, T>, "actions" | "onFocusError"> {
  /** The record, with everything that can be done with it: `useRecord(…)` of client-framework. */
  record: RecordReading<T>;
  /** What the screen is called. Without it, the record's own name, and its structure's until it is
   *  read. */
  title?: string;
  /** Its parts. Without them, every field its structure shows in a form (`formOf`): its values
   *  first, and what it holds whole and its lists, a part each. */
  sections?: readonly RecordFormSection<T>[];
}

/** The parts of a form nobody wrote, by what its structure says. */
function sectionsOf<T extends object>({
  meta,
  definition,
  locale,
}: RecordReading<T>): RecordFormSection<T>[] {
  const { fields, sections, pages } = formOf(meta, definition.summary);
  const first = { id: "fields", title: "Datos", fields };
  const others = [...sections, ...pages].map((name) => ({
    id: name,
    title: fieldLabelOf(meta, name, locale),
    fields: [name],
  }));
  return [first, ...others] as unknown as RecordFormSection<T>[];
}

/**
 * One record, drawn on a phone: of the phone's tables, of a service, or an object in hand. It is handed
 * the record of client-framework — the very one a screen of the web is handed —: what was typed, what is
 * missing, the conflict and the save are that record's, and only how it looks is the phone's.
 *
 *     // every field its structure shows
 *     <RecordForm record={useRecord(ticketRecord, id)} onBack={close} />
 *
 *     // its parts by the names of their fields, and one drawn by the screen
 *     <RecordForm record={ticket} title="Ticket" onBack={close} sections={[
 *       { id: "data", title: "Datos", fields: ["title", "customer_id"] },
 *       { id: "photo", title: "Foto", render: ({ record, change }) => (
 *         <Camera photo={record.photo} onTaken={(photo) => change({ photo })} />
 *       ) },
 *     ]} />
 */
export function RecordForm<T extends object>({
  record,
  title,
  sections,
  actions,
  onFocusError,
  ...path
}: RecordFormProps<T>) {
  const { shown, gestures } = useRecordForm(record, path);
  const { meta, definition, locale } = record;
  const byStructure = useMemo(
    () => sectionsOf({ meta, definition, locale } as RecordReading<T>),
    [meta, definition, locale],
  );
  const name = record.record === null ? null : nameHeldBy(meta, record.record, locale);
  return (
    <RecordView<T, T>
      actions={actions}
      gestures={gestures}
      onFocusError={onFocusError}
      sections={(sections ?? byStructure).map((section) => ({
        ...section,
        render:
          section.render ??
          (() => (
            <>
              {(section.fields ?? []).map((name) => (
                <RecordField key={name} name={name} record={record} />
              ))}
            </>
          )),
      }))}
      shown={shown}
      title={title ?? name ?? nameOf(meta, locale)}
    />
  );
}
