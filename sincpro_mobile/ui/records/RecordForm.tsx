import {
  aggregateNameOf,
  type AggregateReading,
  AggregatesContext,
  type RecordReading,
  useJoinedAggregate,
} from "@sincpro/client-framework/react";
import { fieldLabelOf, type FieldName, formOf } from "@sincpro/client-framework/records";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
} from "react";

import { type RecordFormPath, useRecordForm } from "./hooks";
import { RecordField } from "./RecordField";
import {
  type RecordFields,
  RecordPart,
  RecordView,
  type RecordViewProps,
} from "./RecordView";
import type { RecordSection } from "./sections";
import { titleOf } from "./words";

/** A part of a form: its fields by their names, or drawn by the screen. */
export interface RecordFormSection<T extends object> extends Omit<RecordSection, "fields"> {
  /** Its fields. What is refused of them is said in it. */
  fields?: readonly FieldName<T>[];
  /** How it is drawn. Without it, its `fields` in their order, each by its structure. */
  render?: (fields: RecordFields<T, T, FieldName<T>>) => ReactNode;
}

interface DrawnRecord<T extends object>
  extends Pick<RecordFormPath<T>, "onSaved">, Pick<RecordViewProps<T, T>, "actions"> {
  /** What it is called. Without it, the record's own name, and its structure's until it is read. */
  title?: string;
  /** Its parts. Without them, every field its structure shows in a form (`formOf`): its values
   *  first, and what it holds whole and its lists, a part each. */
  sections?: readonly RecordFormSection<T>[];
}

/** One record that is a screen: it has a bar, a way back and the ones it was opened among. What is only
 *  of a part does not compile here, where it would do nothing. */
interface RecordAsScreen<T extends object>
  extends
    DrawnRecord<T>,
    Pick<RecordFormPath<T>, "onBack" | "trail" | "onMove">,
    Pick<RecordViewProps<T, T>, "onFocusError">,
    Partial<Record<"absent", never>> {
  /** The record, with everything that can be done with it: `useRecord(…)` of client-framework. */
  record: RecordReading<T>;
  embedded?: false;
}

/** One record inside another screen: a part of it. */
interface RecordAsPart<T extends object> extends DrawnRecord<T> {
  /** The record, or that there is none: what `useRecord(…)` and `useAggregates(…)` answer. */
  record: AggregateReading<T>;
  /** It is a part of the screen it is written in: no bar and no way back of its own. */
  embedded: true;
  /** What is drawn while there is none. Without it, nothing. */
  absent?: ReactNode;
}

export type RecordFormProps<T extends object> = RecordAsPart<T> | RecordAsScreen<T>;

/** The parts of a form nobody wrote, by what its structure says: its values, and each thing it holds
 *  whole. Inside another screen they are one, where each thing already says what it is. */
function sectionsOf<T extends object>(
  { meta, definition, locale }: RecordReading<T>,
  isPart: boolean,
): RecordFormSection<T>[] {
  const { fields, sections, pages } = formOf(meta, definition.summary);
  const whole = [...sections, ...pages];
  const first = {
    id: "fields",
    title: "Datos",
    fields: isPart ? [...fields, ...whole] : fields,
  };
  const others = isPart
    ? []
    : whole.map((name) => ({
        id: name,
        title: fieldLabelOf(meta, name, locale),
        fields: [name],
      }));
  return [first, ...others] as unknown as RecordFormSection<T>[];
}

/** Its parts as they are drawn: the ones written, or the ones its structure says. */
function useDrawnSections<T extends object>(
  record: RecordReading<T>,
  sections: readonly RecordFormSection<T>[] | undefined,
  { isPart }: { isPart: boolean },
): RecordViewProps<T, T>["sections"] {
  const { meta, definition, locale } = record;
  const byStructure = useMemo(
    () => sectionsOf({ meta, definition, locale } as RecordReading<T>, isPart),
    [meta, definition, locale, isPart],
  );
  return (sections ?? byStructure).map((section) => ({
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
  }));
}

/** Who is told what a record drawn inside a screen holds unsaved, by its name: it is asked about before
 *  leaving. `null` is that it holds nothing. */
const UnsavedInsideContext = createContext<
  ((part: string, name: string | null) => void) | null
>(null);

function FormScreen<T extends object>({
  record,
  title,
  sections,
  actions,
  onFocusError,
  ...path
}: Omit<RecordAsScreen<T>, "embedded" | "absent">) {
  const [unsaved, setUnsaved] = useState<readonly { part: string; name: string }[]>([]);
  const tell = useCallback((part: string, name: string | null) => {
    setUnsaved((before) => {
      const others = before.filter((one) => one.part !== part);
      return name === null ? others : [...others, { part, name }];
    });
  }, []);
  const { shown, gestures } = useRecordForm(record, {
    ...path,
    unsavedInside: unsaved.map(({ name }) => name),
  });
  const drawn = useDrawnSections(record, sections, { isPart: false });
  return (
    // It is about one record: the ones drawn inside it are its guests, and each one stores itself.
    <AggregatesContext.Provider value={null}>
      <UnsavedInsideContext.Provider value={tell}>
        <RecordView<T, T>
          actions={actions}
          gestures={gestures}
          onFocusError={onFocusError}
          sections={drawn}
          shown={shown}
          title={title ?? titleOf(record)}
        />
      </UnsavedInsideContext.Provider>
    </AggregatesContext.Provider>
  );
}

/** Enters the save of the screen around: it is not one of the records that screen declared. */
function Joined<T extends object>({ record }: { record: RecordReading<T> }) {
  useJoinedAggregate(record);
  return null;
}

function FormPart<T extends object>({
  record,
  title,
  sections,
  actions,
  onSaved,
}: DrawnRecord<T> & { record: RecordReading<T> }) {
  const aggregates = useContext(AggregatesContext);
  const tellUnsaved = useContext(UnsavedInsideContext);
  const part = useId();
  const { shown, gestures } = useRecordForm(record, { onSaved });
  const drawn = useDrawnSections(record, sections, { isPart: true });
  const name = title ?? aggregateNameOf(record);
  const { unsaved, save } = record.edit;
  useEffect(() => {
    if (!unsaved) return;
    tellUnsaved?.(part, name);
    return () => tellUnsaved?.(part, null);
  }, [tellUnsaved, part, unsaved, name]);
  const isDeclared =
    aggregates !== null &&
    Object.values(aggregates.records).some(({ edit }) => edit.save === save);
  return (
    <>
      {aggregates === null || isDeclared ? null : <Joined record={record} />}
      <RecordPart<T, T>
        actions={actions}
        gestures={gestures}
        isStoredWithOthers={aggregates !== null}
        sections={drawn}
        shown={shown}
        title={name}
      />
    </>
  );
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
 *
 *     // a part of another screen: no bar and no way back of its own
 *     <RecordForm record={invoice} embedded title="Factura" />
 *
 * Embedded, it stores itself, and the screen it is in asks about it before leaving. Inside an
 * `AggregatesScreen` the screen stores it with the others, and it has no buttons.
 */
export function RecordForm<T extends object>(props: RecordFormProps<T>) {
  if (!props.embedded) return <FormScreen {...props} />;
  const { record, absent = null, embedded: _isPart, ...part } = props;
  return record.status === "absent" ? absent : <FormPart {...part} record={record} />;
}
