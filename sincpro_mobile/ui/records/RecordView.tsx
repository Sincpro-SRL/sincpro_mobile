import type { RecordIssue } from "@sincpro/mobile/records";
import { Actions } from "@sincpro/mobile-ui/Actions";
import { Dialog } from "@sincpro/mobile-ui/Dialog";
import { Feedback } from "@sincpro/mobile-ui/Feedback";
import { Form } from "@sincpro/mobile-ui/Form";
import { Navigation } from "@sincpro/mobile-ui/Navigation";
import { FormViewV2 } from "@sincpro/mobile-ui/views/FormViewV2";
import { type ReactNode, useRef, useState } from "react";
import { Keyboard, View } from "react-native";

import { type RecordFieldPath, type RecordSection, sectionsWithIssues } from "./sections";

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
  const { record, draft, issues, status, place, asks, blocked } = shown;
  const busy = status === "saving" || status === "loading";
  const choice = useRef<"save" | "discard" | null>(null);
  const [closing, setClosing] = useState(false);
  const { leave, move } = gestures;
  const fields =
    record && draft
      ? {
          record,
          draft,
          disabled: busy || shown.readonly === true,
          change: gestures.change,
          error: (field: string) => issues.find((issue) => issue.id === field)?.message,
        }
      : null;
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
                {shown.outdated || shown.conflict ? (
                  <Feedback.Banner
                    action={
                      <Actions.Button
                        disabled={busy}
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
                ) : null}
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
            <Form.DirtyActions
              blocked={blocked}
              error={
                shown.refused && !blocked
                  ? (shown.why ??
                    "No se pudo guardar. Revisa los cambios e inténtalo de nuevo.")
                  : undefined
              }
              onDiscard={gestures.discard}
              onSave={() => {
                Keyboard.dismiss();
                void gestures.save();
              }}
              saving={busy}
            />
          </FormViewV2.Footer>
        ) : null}
      </Form.Sections.Root>
      <Dialog.ActionSheet
        actions={[
          ...(asks === "reload"
            ? []
            : [
                {
                  label: "Guardar y continuar",
                  disabled: !!blocked,
                  onPress: () => {
                    choice.current = "save" as const;
                  },
                },
              ]),
          {
            label: asks === "reload" ? "Descartar y recargar" : "Descartar y continuar",
            destructive: true,
            onPress: () => {
              choice.current = "discard";
            },
          },
        ]}
        cancelLabel="Seguir editando"
        message={blocked ?? "¿Qué quieres hacer con tu edición?"}
        onClose={() => setClosing(true)}
        onClosed={() => {
          const decision = choice.current;
          choice.current = null;
          setClosing(false);
          if (decision) gestures.resolve(decision);
          else gestures.cancel();
        }}
        title="Cambios sin guardar"
        visible={!!asks && !closing && !busy}
      />
    </FormViewV2.Root>
  );
}
