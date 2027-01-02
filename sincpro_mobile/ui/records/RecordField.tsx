import {
  type CollectionFrom,
  type FieldReading,
  fieldsOfRecord,
  readField,
  type RecordReading,
  useDefinition,
  useEntityFor,
  useGlobalContext,
  useNameOf,
} from "@sincpro/client-framework/react";
import {
  fieldKindOf,
  fieldLabelOf,
  fieldMetaOf,
  type FieldName,
  keyTextOf,
  knownModelOf,
  readMatching,
  recordKeyOf,
  recordNameOf,
  type RelationField as Relation,
  relationFieldOf,
  summaryOf,
  textOf,
  valueAt,
  valueModelOf,
} from "@sincpro/client-framework/records";
import type { AnyRecord } from "@sincpro/criteria";
import { Display } from "@sincpro/mobile-ui/Display";
import { Form } from "@sincpro/mobile-ui/Form";
import { memo, type ReactNode, useCallback } from "react";
import { View } from "react-native";

import { type FieldControl, ValueControl } from "./ValueControl";

export interface RecordFieldProps<T extends object> {
  /** The record on screen: `useRecord(…)` of client-framework. */
  record: RecordReading<T>;
  /** The field, or a part of a value it holds whole, by its path: `receipt.number`. */
  name: FieldName<T>;
  /** The control, the screen's way, in place of the one the structure asks for. */
  as?: (control: FieldControl) => ReactNode;
  /** What it is chosen from: rows, a source, a collection. Without it, what the application declared
   *  for what the field points at. */
  from?: CollectionFrom<object>;
  /** The chosen one was pressed: its key. Without it, it opens nothing. */
  onOpen?: (key: string) => void;
}

type Field = Omit<FieldReading, "owner" | "ownerId">;

const labelOf = ({ meta, name, locale }: Field) => fieldLabelOf(meta, name, locale);

const controlOf = (field: Field): FieldControl => ({
  value: field.value,
  set: (value) => field.set(field.name, value),
  label: labelOf(field),
  error: field.error,
  required: field.isRequired,
  readonly: field.isReadonly,
});

/** What nobody types over: its word and its text. */
const ReadField = memo(function ReadField(field: Field) {
  const { meta, name, value, locale } = field;
  return (
    <Display.KeyValue
      label={labelOf(field)}
      value={textOf(meta, name, value, locale) ?? "—"}
    />
  );
});

/** A value of one type: read, or written with the control that type asks for. */
const PlainField = memo(function PlainField(field: Field) {
  if (field.isReadonly) return <ReadField {...field} />;
  const { meta, name, locale } = field;
  return (
    <ValueControl
      control={controlOf(field)}
      locale={locale}
      {...valueModelOf(meta, name, locale)}
    />
  );
});

/** The lines a record holds, each by its name and what tells it apart. */
function LinesField(field: Field) {
  const { meta, name, value, locale } = field;
  const definition = fieldMetaOf(meta, name)?.definition ?? null;
  const lines: readonly AnyRecord[] = Array.isArray(value) ? value : [];
  return (
    <Form.LineItems
      getSummary={(line) => {
        const said = summaryOf(definition, line, { locale });
        return { title: said.name, detail: said.description ?? undefined };
      }}
      items={lines}
      keyExtractor={(line) => recordKeyOf(definition, line)}
      readOnly
      title={labelOf(field)}
    />
  );
}

interface RelationFieldProps {
  field: Field;
  relation: Relation;
  /** The key it holds, and the record it came with, when it brought it. */
  id: string;
  held: unknown;
  from: CollectionFrom<object>;
  onOpen?: (key: string) => void;
}

/**
 * Another record, chosen in the sheet of the phone: looked for by its name among whoever has them, and
 * written by its key.
 */
function RelationField({ field, relation, id, held, from, onOpen }: RelationFieldProps) {
  const { operations, metas, locale } = useGlobalContext();
  const definition = useDefinition(from);
  const { summary } = definition;
  const { set, error, isReadonly, isRequired } = field;
  const brought =
    typeof held === "object" && held !== null
      ? recordNameOf(relation.field.definition, held as AnyRecord, locale)
      : undefined;
  const name = useNameOf(definition, id) ?? (brought || id);
  const search = useCallback(
    async (text: string) => {
      const known = knownModelOf(metas, definition);
      const page = await readMatching(definition, text, { operations, meta: known });
      return page.rows.map((row) => {
        const said = summaryOf(page.meta, row, { fields: summary, locale });
        return {
          value: recordKeyOf(page.meta ?? definition, row),
          label: said.name,
          description: said.description ?? undefined,
        };
      });
    },
    [definition, metas, operations, summary, locale],
  );
  return (
    <Form.PickerField<string>
      error={error}
      label={labelOf(field)}
      onChange={(key) => set(relation.key, key)}
      onClear={
        isRequired
          ? undefined
          : () => {
              set(relation.key, null);
              // The record held beside its key goes with it; a key alone has nothing beside.
              if (relation.held) set(relation.relation, null);
            }
      }
      onOpen={onOpen}
      readOnly={isReadonly}
      search={search}
      selectedLabel={name}
      value={id === "" ? null : id}
    />
  );
}

/**
 * One field of a record, from its structure: its word, whether it shows and may be written now, what
 * was refused of it, and the control its value asks for. It is the field a screen of the web draws,
 * read by the same rules of client-framework; only the control is the phone's.
 *
 *     <RecordField record={ticket} name="title" />
 *     <RecordField record={ticket} name="customer_id" from={customers} onOpen={openCustomer} />
 *     <RecordField record={ticket} name="priority" as={({ value, set }) => (
 *       <Stars value={Number(value)} onChange={set} />
 *     )} />
 *
 * The lines it holds, its files and what no control writes are read: a screen that writes them draws
 * its own (`as`).
 */
export function RecordField<T extends object>({
  record,
  name,
  as,
  from,
  onOpen,
}: RecordFieldProps<T>) {
  const { meta } = record;
  const pointed = useEntityFor(relationFieldOf(meta, name)?.target)?.collection;
  const fields = fieldsOfRecord(record);
  const { isVisible, owner: _owner, ownerId: _ownerId, ...field } = readField(fields, name);
  if (!isVisible) return null;
  if (as !== undefined) return <>{as(controlOf(field))}</>;
  const kind = fieldKindOf<CollectionFrom<object>>(meta, name, from ?? pointed);
  switch (kind.kind) {
    case "embedded":
      return (
        <View className="gap-3">
          <Display.SectionHeader className="px-0" title={labelOf(field)} variant="group" />
          {kind.parts.map((part) => (
            <RecordField
              key={part}
              name={`${name}.${part}` as FieldName<T>}
              record={record}
            />
          ))}
        </View>
      );
    case "relation":
      return (
        <RelationField
          field={field}
          from={kind.target}
          held={valueAt(meta, fields.values, kind.relation.relation)}
          id={keyTextOf(valueAt(meta, fields.values, kind.relation.key))}
          onOpen={onOpen}
          relation={kind.relation}
        />
      );
    case "lines":
      return <LinesField {...field} />;
    case "boolean":
    case "choices":
    case "plain":
      return <PlainField {...field} />;
    default:
      return <ReadField {...field} />;
  }
}
