import type { RecordIssue } from "@sincpro/mobile/records";
import { Actions } from "@sincpro/mobile-ui/Actions";
import { Feedback } from "@sincpro/mobile-ui/Feedback";
import { Form } from "@sincpro/mobile-ui/Form";
import { Navigation } from "@sincpro/mobile-ui/Navigation";
import { Typography } from "@sincpro/mobile-ui/Typography";
import { FormViewV2 } from "@sincpro/mobile-ui/views/FormViewV2";
import type { ReactNode } from "react";
import { Keyboard, View } from "react-native";

import { type RecordFieldPath, type RecordSection, sectionsWithIssues } from "./sections";
import { UnsavedSheet } from "./UnsavedSheet";

/** What a section of a form draws with: the record, what is being written, and how it is changed. Its
 *  fields are named as whoever holds the record names them. */
export interface RecordFields<T, D, Field extends string = RecordFieldPath<D>> {
  record: T;
  draft: Readonly<D>;
  disabled: boolean;
  change: (patch: Partial<D>) => void;
  error: (field: Field) => string | undefined;
}

/** What a form says around the record, whoever holds it. */
export interface RecordFrame<T extends object, D extends object> {
  title: string;
  sections: readonly (RecordSection<NoInfer<D>> & {
    render: (fields: RecordFields<T, D>) => ReactNode;
  })[];
  onFocusError?: (field: string) => void;
  actions?: ReactNode;
}

export interface RecordViewProps<T extends object, D extends object> extends Omit<
  RecordFrame<T, D>,
  "sections"
> {
  /** Its parts, already drawn by whoever knows the fields. */
  sections: readonly (RecordSection & {
    render: (fields: RecordFields<T, D, string>) => ReactNode;
  })[];
  shown: ShownRecord<T, D>;
  gestures: RecordGestures<D>;
}

/** How one record is, for it to be drawn: nothing of who reads it nor of who stores it. */
export interface ShownRecord<T extends object, D extends object> {
  /** Another record is another form: what was unfolded and focused is not carried to it. */
  key: string;
  status: "loading" | "failed" | "ready" | "saving";
  record?: T;
  draft?: Readonly<D>;
  dirty: boolean;
  /** Nobody stores it: its fields are read. */
  readonly?: boolean;
  issues: readonly RecordIssue[];
  /** Why it cannot be stored yet, in the person's words. */
  blocked?: string;
  /** Somebody stored it since it was read. */
  conflict: boolean;
  /** Storing it was refused, and no field says why. */
  refused: boolean;
  /** Why it could not be opened or stored, in the person's words. Without them, the phone's own. */
  why?: string;
  /** It could not be read again: what is on screen is from before. */
  outdated: boolean;
  /** What is drawn inside it, stores itself and holds something unsaved, by their names: storing this
   *  one does not store them. */
  unsavedInside?: readonly string[];
  /** Its place among the ones it was opened from. */
  place?: { position: number; total: number };
  /** Something was asked that would lose what was typed: the person is asked first. */
  asks?: "leave" | "reload";
}

/** What the person does with it. */
export interface RecordGestures<D extends object> {
  change: (patch: Partial<D>) => void;
  save: () => Promise<unknown>;
  discard: () => void;
  reload: () => void;
  /** Without it there is no way back: it is not a screen of its own. */
  leave?: () => void;
  move?: (position: number) => void;
  /** What they chose to do with what was typed, or to go on writing. */
  resolve: (choice: "save" | "discard") => void;
  cancel: () => void;
}

type Drawn<T extends object, D extends object> = Pick<
  RecordViewProps<T, D>,
  "shown" | "gestures"
>;

const isBusy = ({ status }: Pick<ShownRecord<never, never>, "status">) =>
  status === "saving" || status === "loading";

/** What its sections draw with, once it was read. */
function fieldsOf<T extends object, D extends object>({ shown, gestures }: Drawn<T, D>) {
  const { record, draft, issues, readonly } = shown;
  if (!record || !draft) return null;
  const fields: RecordFields<T, D, string> = {
    record,
    draft,
    disabled: isBusy(shown) || readonly === true,
    change: gestures.change,
    error: (field) => issues.find((issue) => issue.id === field)?.message,
  };
  return fields;
}

/** Somebody stored it since, or it could not be read again: what was typed stays, and theirs is a press
 *  away. */
function NewerNotice<T extends object, D extends object>({ shown, gestures }: Drawn<T, D>) {
  if (!shown.outdated && !shown.conflict) return null;
  return (
    <Feedback.Banner
      action={
        <Actions.Button
          disabled={isBusy(shown)}
          onPress={gestures.reload}
          title="Recargar"
          variant="link"
        />
      }
      message={
        shown.outdated
          ? "No se pudo actualizar. Conservamos tu edición."
          : "Hay una versión más reciente."
      }
      tone="warning"
    />
  );
}

/** Stores what was typed, or lets it go. */
function SaveBar<T extends object, D extends object>({
  shown,
  gestures,
  saveLabel,
}: Drawn<T, D> & { saveLabel?: string }) {
  const { blocked, refused, why } = shown;
  return (
    <Form.DirtyActions
      blocked={blocked}
      error={
        refused && !blocked
          ? (why ?? "No se pudo guardar. Revisa los cambios e inténtalo de nuevo.")
          : undefined
      }
      onDiscard={gestures.discard}
      onSave={() => {
        Keyboard.dismiss();
        void gestures.save();
      }}
      saveLabel={saveLabel}
      saving={isBusy(shown)}
    />
  );
}

/** What was asked for that would lose what was typed, asked first. */
function UnsavedOf<T extends object, D extends object>({ shown, gestures }: Drawn<T, D>) {
  const { asks, blocked, unsavedInside = [] } = shown;
  const inside =
    asks === "leave" && unsavedInside.length > 0
      ? `Falta guardar: ${unsavedInside.join(", ")}`
      : undefined;
  return (
    <UnsavedSheet
      asks={asks}
      blocked={blocked ?? inside}
      busy={isBusy(shown)}
      cancel={gestures.cancel}
      resolve={gestures.resolve}
    />
  );
}

/**
 * One record, drawn on a phone: its bar, its sections, what has to be corrected, and what is done with
 * what was typed when they leave. It is handed a record and its gestures, and knows nobody: the session
 * of this library (`RecordScreen`) and a record of client-framework (`RecordForm`) are the same drawing.
 */
export function RecordView<T extends object, D extends object>({
  title,
  sections,
  onFocusError,
  actions,
  shown,
  gestures,
}: RecordViewProps<T, D>) {
  const { record, issues, status, place } = shown;
  const busy = isBusy(shown);
  const { leave, move } = gestures;
  const fields = fieldsOf({ shown, gestures });
  return (
    <FormViewV2.Root
      errorMessage={shown.why ?? "No se pudo abrir el registro."}
      hasError={status === "failed"}
      item={record ?? null}
      name={title}
      onBack={
        leave
          ? () => {
              Keyboard.dismiss();
              leave();
            }
          : undefined
      }
      onRetry={gestures.reload}
    >
      <Form.Sections.Root
        key={shown.key}
        onFocusError={onFocusError}
        sections={sectionsWithIssues(sections, issues)}
      >
        <FormViewV2.Header
          actions={
            <>
              {actions}
              {place && move && place.total > 1 && place.position > 0 ? (
                <Navigation.Pager
                  disabled={busy}
                  onChange={(position) => {
                    Keyboard.dismiss();
                    move(position);
                  }}
                  position={place.position}
                  total={place.total}
                />
              ) : null}
            </>
          }
        >
          {fields ? <Form.Sections.Index /> : null}
        </FormViewV2.Header>
        {!fields && status !== "failed" ? (
          <Feedback.SkeletonLayout variant="record" />
        ) : (
          <FormViewV2.Content withMargin>
            {fields ? (
              <View className="gap-3 pt-4">
                <Form.Sections.Summary />
                <NewerNotice gestures={gestures} shown={shown} />
                {sections.map((section) => (
                  <Form.Sections.Panel className="gap-3" id={section.id} key={section.id}>
                    {section.render(fields)}
                  </Form.Sections.Panel>
                ))}
              </View>
            ) : null}
          </FormViewV2.Content>
        )}
        {shown.dirty ? (
          <FormViewV2.Footer>
            <SaveBar gestures={gestures} shown={shown} />
          </FormViewV2.Footer>
        ) : null}
      </Form.Sections.Root>
      <UnsavedOf gestures={gestures} shown={shown} />
    </FormViewV2.Root>
  );
}

/** What was refused of the fields that none of its parts names: nobody else would say it. */
function UnsaidIssues({
  issues,
  sections,
}: {
  issues: readonly RecordIssue[];
  sections: readonly RecordSection[];
}) {
  const named = sections.flatMap(({ fields = [] }) => fields);
  const unsaid = issues.filter(({ id }) => !named.includes(id));
  if (unsaid.length === 0) return null;
  return (
    <Feedback.Banner
      message={unsaid.map(({ label, message }) => `${label}: ${message}`).join(" ")}
      tone="danger"
    />
  );
}

export interface RecordPartProps<T extends object, D extends object> extends Pick<
  RecordViewProps<T, D>,
  "sections" | "shown" | "gestures" | "actions"
> {
  /** What heads it. */
  title?: string;
  /** The screen it is in stores it with the others: it has no buttons of its own. */
  isStoredWithOthers?: boolean;
}

/**
 * The same record drawn inside another screen: a sale and its invoice, one under the other. Its parts
 * are one after the other, with no bar, and it stores itself unless the screen stores all of them
 * (`AggregatesScreen`). The margin around it is the screen's.
 */
export function RecordPart<T extends object, D extends object>({
  title,
  sections,
  actions,
  shown,
  gestures,
  isStoredWithOthers = false,
}: RecordPartProps<T, D>) {
  const fields = fieldsOf({ shown, gestures });
  return (
    <View>
      <FormViewV2.Content.Group title={title} withMargin={false}>
        {shown.status === "failed" ? (
          <Feedback.Error
            message={shown.why ?? "No se pudo abrir el registro."}
            onRetry={gestures.reload}
          />
        ) : fields ? (
          <View className="gap-3">
            <UnsaidIssues issues={shown.issues} sections={sections} />
            <NewerNotice gestures={gestures} shown={shown} />
            {sections.map((section) => (
              <View className="gap-3" key={section.id}>
                {sections.length > 1 ? (
                  <Typography.Text semibold>{section.title}</Typography.Text>
                ) : null}
                {section.render(fields)}
              </View>
            ))}
            {actions}
            {shown.dirty && !isStoredWithOthers ? (
              <SaveBar
                gestures={gestures}
                saveLabel={title === undefined ? undefined : `Guardar ${title}`}
                shown={shown}
              />
            ) : null}
          </View>
        ) : (
          <Feedback.SkeletonLayout variant="record" />
        )}
        <UnsavedOf gestures={gestures} shown={shown} />
      </FormViewV2.Content.Group>
    </View>
  );
}
