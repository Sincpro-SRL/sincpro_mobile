import {
  defineScreen,
  defineState,
  extensionPoint,
  type MobileComposer,
  type MobileModule,
  type MobileRuntime,
  type ScreenProps,
} from "@sincpro/mobile/composer";
import { RecordActionScope } from "@sincpro/mobile/records";
import type { ComponentType } from "react";

const scopes = defineState("billing.actions", () => new Map<string, RecordActionScope>());

export function paymentActions(runtime: MobileRuntime, paymentId: string) {
  const payments = runtime.get(scopes);
  let scope = payments.get(paymentId);
  if (!scope) {
    scope = new RecordActionScope(runtime.signal);
    payments.set(paymentId, scope);
  }
  return scope;
}

type PaymentParams = { id: string };
export const payment = defineScreen<PaymentParams>("billing.payment", {
  decode(raw) {
    if (typeof raw !== "string" || !/^[a-zA-Z0-9-]+$/.test(raw))
      throw new Error("Invalid payment id");
    return { id: raw };
  },
});
export const receiptTools = extensionPoint<{
  label: string;
  run: (composer: MobileComposer) => Promise<void>;
}>("billing.receipt.tools");

export function billing(view?: ComponentType<ScreenProps<PaymentParams>>): MobileModule {
  return { id: "billing", screens: [payment.bind(view)] };
}

export const printing = defineState("devices.enabled", () => false);
export const printerChoice = defineState<string | undefined>(
  "devices.printer",
  () => undefined,
);
export const printer = defineScreen<void, string>("devices.printer", {
  presentation: "sheet",
});

export async function choosePrinter(composer: MobileComposer) {
  const selected = await composer.pick(printer, undefined);
  if (
    selected !== undefined &&
    !composer.runtime.signal.aborted &&
    composer.runtime.get(printing)
  ) {
    composer.runtime.set(printerChoice, selected);
  }
}

export function devices(view?: ComponentType<ScreenProps<void, string>>): MobileModule {
  return {
    id: "devices",
    enabled: (runtime) => runtime.get(printing),
    screens: [printer.bind(view)],
    contributions: [
      receiptTools.add({
        id: "choose-printer",
        label: "Elegir impresora",
        run: choosePrinter,
      }),
    ],
  };
}
