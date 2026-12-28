/// <reference types="nativewind/types" />

import { type ScreenProps } from "@sincpro/mobile/composer";
import {
  useComposer,
  useContributions,
  useRuntime,
  useRuntimeState,
} from "@sincpro/mobile/ui/composer";
import { useRecordBlock, useRecordWorkspace } from "@sincpro/mobile/ui/records";
import { Actions } from "@sincpro/mobile-ui/Actions";
import { Typography } from "@sincpro/mobile-ui/Typography";
import { View } from "react-native";

import { Collection } from "../collections/Collections";
import { amount, type collections } from "../collections/model";
import {
  billing,
  devices,
  payment,
  paymentActions,
  printerChoice,
  printing,
  receiptTools,
} from "./modules";

const printers = [
  { id: "truck", label: "Móvil · Vehículo 12" },
  { id: "office", label: "Caja · Sucursal centro" },
];

function PrinterPicker({ finish, cancel }: ScreenProps<void, string>) {
  return (
    <View className="gap-3 p-5">
      <Typography.Heading>Impresora de recibos</Typography.Heading>
      {printers.map((item) => (
        <Actions.Button
          key={item.id}
          onPress={() => finish(item.id)}
          title={item.label}
          variant="outline"
        />
      ))}
      <Actions.Button onPress={cancel} title="Cancelar" variant="link" />
    </View>
  );
}

export function receiptModules(model: ReturnType<typeof collections>) {
  function Payment({ params, cancel }: ScreenProps<{ id: string }>) {
    const runtime = useRuntime();
    return (
      <Collection
        actionScope={paymentActions(runtime, params.id)}
        feed={runtime.changes}
        model={model}
        onBack={cancel}
        online={false}
        paymentId={params.id}
      />
    );
  }
  return [billing(Payment), devices(PrinterPicker)];
}

/** Custom UI. The host owns this page and decides where to put the tools. */
export function RouteStop({
  model,
  paymentId,
}: {
  model: ReturnType<typeof collections>;
  paymentId: string;
}) {
  const composer = useComposer();
  const tools = useContributions(receiptTools);
  const workspace = useRecordWorkspace(composer.runtime.changes);
  const bill = useRecordBlock(workspace, model.payments, paymentId);
  const person = useRecordBlock(workspace, model.members, bill.state?.record?.memberId);
  const row = bill.state?.record;
  const failure = bill.state?.status === "failed" || person.state?.status === "failed";
  if (failure)
    return (
      <View className="gap-3 p-5">
        <Typography.Text>No se pudo cargar la parada.</Typography.Text>
        <Actions.Button onPress={() => workspace.refresh()} title="Reintentar" />
      </View>
    );
  if (!row)
    return (
      <View className="p-5">
        <Typography.Text>Cargando parada…</Typography.Text>
      </View>
    );
  return (
    <View className="gap-4 p-5">
      <Typography.Text>Ruta 12 · Parada 3</Typography.Text>
      <Typography.Heading>{person.state?.record?.name ?? "Cobranza"}</Typography.Heading>
      <Typography.Text>
        {row.name} · {amount(row.total())} · {row.approved ? "Aprobado" : "Pendiente"}
      </Typography.Text>
      <Actions.Button
        onPress={() => composer.open(payment, { id: paymentId })}
        title="Ver cobranza"
      />
      {tools.map((tool) => (
        <Actions.Button
          key={tool.id}
          onPress={() => tool.run(composer)}
          title={tool.label}
          variant="outline"
        />
      ))}
    </View>
  );
}

export function DeviceSettings() {
  const runtime = useRuntime();
  const enabled = useRuntimeState(printing);
  const choice = useRuntimeState(printerChoice);
  return (
    <View className="gap-2 p-5">
      <Typography.Heading>Impresión</Typography.Heading>
      <Typography.Text>
        {enabled
          ? (printers.find((item) => item.id === choice)?.label ??
            "Sin impresora seleccionada")
          : "Módulo inactivo"}
      </Typography.Text>
      <Actions.Button
        onPress={() => runtime.set(printing, !enabled)}
        title={enabled ? "Desactivar impresión" : "Activar impresión"}
        variant="secondary"
      />
    </View>
  );
}
