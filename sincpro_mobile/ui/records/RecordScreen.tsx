import { type RecordKey, type RecordSession } from "@sincpro/mobile/records";
import { Actions } from "@sincpro/mobile-ui/Actions";
import { Dialog } from "@sincpro/mobile-ui/Dialog";
import { Feedback } from "@sincpro/mobile-ui/Feedback";
import { Form } from "@sincpro/mobile-ui/Form";
import { Navigation } from "@sincpro/mobile-ui/Navigation";
import { FormViewV2 } from "@sincpro/mobile-ui/views/FormViewV2";
import { type ReactNode, useRef, useState } from "react";
import { Keyboard, View } from "react-native";

import { recordParts } from "./composition";
import { useRecord } from "./hooks";
import { type RecordFieldPath, type RecordSection, sectionsWithIssues } from "./sections";

export interface RecordFields<T, D> {
  record: T;
  draft: Readonly<D>;
  disabled: boolean;
  change: (patch: Partial<D>) => void;
  error: (field: RecordFieldPath<D>) => string | undefined;
}
export interface RecordScreenProps<T extends object, K extends RecordKey, D extends object> {
  session: RecordSession<T, K, D>;
  title: string;
  sections: readonly (RecordSection<NoInfer<D>> & {
    render: (fields: RecordFields<T, D>) => ReactNode;
  })[];
  onFocusError?: (field: string) => void;
  actions?: ReactNode;
  onSaved?: (record: T) => void;
}
function SingleRecordScreen<T extends object, K extends RecordKey, D extends object>({
  session,
  title,
  sections,
  onFocusError,
  actions,
  onSaved,
}: RecordScreenProps<T, K, D>) {
  const state = useRecord(session);
  const { record, draft, pending, issues, status } = state;
  const saving = status === "saving";
  const busy = saving || status === "loading";
  const conflict = state.failure?.kind === "conflict";
  const blocked = conflict
    ? "El registro cambió. Recarga antes de guardar."
    : issues.length
      ? "Corrige los campos marcados."
      : undefined;
  const choice = useRef<"save" | "discard" | null>(null);
  const [closing, setClosing] = useState(false);
  const fields =
    record && draft
      ? {
          record,
          draft,
          disabled: busy,
          change: (patch: Partial<D>) => session.change(patch),
          error: (field: string) => issues.find((issue) => issue.id === field)?.message,
        }
      : null;
  async function save() {
    Keyboard.dismiss();
    await session.save(onSaved);
  }
  if (status === "closed") return null;
  return (
    <FormViewV2.Root
      errorMessage="No se pudo abrir el registro."
      hasError={status === "failed"}
      item={record ?? null}
      name={title}
      onBack={
        session.hasBackAction
          ? () => {
              Keyboard.dismiss();
              void session.leave();
            }
          : undefined
      }
      onRetry={() => void session.reload()}
    >
      <Form.Sections.Root
        key={`${typeof state.key}:${state.key}`}
        onFocusError={onFocusError}
        sections={sectionsWithIssues(sections, issues)}
      >
        <FormViewV2.Header
          actions={
            <>
              {actions}
              {state.total > 1 && state.position > 0 ? (
                <Navigation.Pager
                  disabled={busy}
                  onChange={(pos) => {
                    Keyboard.dismiss();
                    void session.move(pos);
                  }}
                  position={state.position}
                  total={state.total}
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
                {state.refreshError || conflict ? (
                  <Feedback.Banner
                    action={
                      <Actions.Button
                        disabled={busy}
                        onPress={() => void session.reload()}
                        title="Recargar"
                        variant="link"
                      />
                    }
                    message={
                      state.refreshError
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
        {state.dirty ? (
          <FormViewV2.Footer>
            <Form.DirtyActions
              blocked={blocked}
              error={
                state.failure && !blocked
                  ? "No se pudo guardar. Revisa los cambios e inténtalo de nuevo."
                  : undefined
              }
              onDiscard={() => session.discard()}
              onSave={() => void save()}
              saving={busy}
            />
          </FormViewV2.Footer>
        ) : null}
      </Form.Sections.Root>
      <Dialog.ActionSheet
        actions={[
          ...(pending?.kind === "reload"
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
            label:
              pending?.kind === "reload" ? "Descartar y recargar" : "Descartar y continuar",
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
          if (decision) void session.resolve(decision, onSaved);
          else session.cancel();
        }}
        title="Cambios sin guardar"
        visible={!!pending && !closing && !busy}
      />
    </FormViewV2.Root>
  );
}
export const RecordScreen = Object.assign(SingleRecordScreen, recordParts);
