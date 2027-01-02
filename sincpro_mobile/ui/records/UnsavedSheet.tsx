import { Dialog } from "@sincpro/mobile-ui/Dialog";
import { useRef, useState } from "react";

export interface UnsavedSheetProps {
  /** What was asked for that would lose what was typed. Without it, it is closed. */
  asks?: "leave" | "reload";
  /** Why it cannot be stored yet, in the person's words. */
  blocked?: string;
  /** Something is being read or stored: it waits. */
  busy: boolean;
  resolve: (choice: "save" | "discard") => void;
  cancel: () => void;
}

/** What is done with what was typed, asked to the person before it is lost. */
export function UnsavedSheet({ asks, blocked, busy, resolve, cancel }: UnsavedSheetProps) {
  const choice = useRef<"save" | "discard" | null>(null);
  const [closing, setClosing] = useState(false);
  return (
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
        if (decision) resolve(decision);
        else cancel();
      }}
      title="Cambios sin guardar"
      visible={!!asks && !closing && !busy}
    />
  );
}
