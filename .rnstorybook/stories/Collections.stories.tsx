import { changeFeed } from "@sincpro/client-framework";
import { fromRows, resource } from "@sincpro/criteria";
import {
  createMobileComposer,
  createRuntime,
  type ScreenVisit,
} from "@sincpro/mobile/composer";
import type { Entity } from "@sincpro/mobile/domain/entity";
import { DomainValidationError, StaleAggregate } from "@sincpro/mobile/exceptions";
import { installWebCrypto } from "@sincpro/mobile/infrastructure/web_crypto";
import { ComposerProvider, ScreenOutlet } from "@sincpro/mobile/ui/composer";
import { RecordScreen, useRecordWorkspace } from "@sincpro/mobile/ui/records";
import { Actions } from "@sincpro/mobile-ui/Actions";
import { Dialog } from "@sincpro/mobile-ui/Dialog";
import { Typography } from "@sincpro/mobile-ui/Typography";
import type { Meta, StoryObj } from "@storybook/react-native";
import { useEffect, useRef, useState } from "react";
import { ScrollView } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { Collection, MemberDetails } from "../../examples/collections/Collections";
import {
  Account,
  collections,
  localCollections,
  Member,
  Payment,
  seed,
  type Store,
} from "../../examples/collections/model";
import { DeviceSettings, receiptModules, RouteStop } from "../../examples/composer/Screens";

installWebCrypto();
function fixture<T extends Entity>(type: typeof Entity, initial: T): Store<T> {
  const copy = (row: T) => type.obj<T>(JSON.parse(row.asJSON()));
  let row = initial;
  return {
    get: async (id) => (id === row.uuid ? copy(row) : null),
    save: async (value) => {
      if (value.version !== row.version) throw new StaleAggregate("Versión anterior");
      value.version++;
      row = copy(value);
    },
    page: (query) => resource(fromRows([row], { identity: "uuid" })).page(query),
  };
}
function Demo({
  entry = "payment",
  online = true,
  details = false,
  withAccount = true,
}: {
  entry?: "payment" | "member";
  online?: boolean;
  details?: boolean;
  withAccount?: boolean;
}) {
  const [data] = useState(() => {
    const { payment, member, account } = seed(),
      feed = changeFeed();
    const transport = localCollections(
      {
        payments: fixture(Payment, payment),
        members: fixture(Member, member),
        accounts: withAccount ? fixture(Account, account) : undefined,
      },
      feed,
    );
    return {
      feed,
      model: collections(transport, { approvalRequiresNetwork: !online }),
      paymentId: payment.uuid,
      memberId: member.uuid,
    };
  });
  return details ? (
    <MemberDetails {...data} online={online} withAccount={withAccount} />
  ) : (
    <Collection {...data} entry={entry} online={online} />
  );
}
function FailedPayments() {
  const workspace = useRecordWorkspace();
  const [batch] = useState(() => {
    const { payment, member } = seed();
    const payments = [payment, seed().payment];
    payments.forEach((row, index) => {
      row.uuid = String(43 + index);
      row.memberId = member.uuid;
    });
    const model = collections(
      localCollections(
        {
          payments: {
            ...fixture(Payment, payment),
            get: async (id) => {
              const row = payments.find((item) => item.uuid === id);
              return row ? Payment.obj<Payment>(JSON.parse(row.asJSON())) : null;
            },
            save: async (row) => {
              if (row.uuid === payment.uuid) throw new StaleAggregate("Versión anterior");
              throw new DomainValidationError("Período cerrado");
            },
          },
          members: fixture(Member, member),
        },
        workspace.changes,
      ),
    );
    return payments.map((row) => model.approve.offer(row)!);
  });
  return (
    <RecordScreen.Root title="Aprobación de pagos" workspace={workspace}>
      <Typography.Text>Pagos #43 y #44 · María Vargas</Typography.Text>
      <Actions.Button
        onPress={async () => {
          if (
            !(await Dialog.requestConfirmation({
              title: "Aprobar pagos",
              message: "Confirmá el cobro de ambos pagos.",
            }))
          )
            return;
          await Promise.all(batch.map((offer) => workspace.run(offer)));
        }}
        title="Aprobar ambos pagos"
      />
    </RecordScreen.Root>
  );
}
function Modules() {
  const [visit, setVisit] = useState<ScreenVisit>();
  const [demo] = useState(() => {
    const { payment, member } = seed();
    const runtime = createRuntime();
    const model = collections(
      localCollections(
        { payments: fixture(Payment, payment), members: fixture(Member, member) },
        runtime.changes,
      ),
    );
    const composer = createMobileComposer({
      runtime,
      modules: receiptModules(model),
      router: {
        present: setVisit,
        dismiss: (closed) =>
          setVisit((current) => (current === closed ? undefined : current)),
      },
    });
    return { composer, model, paymentId: payment.uuid };
  });
  const generation = useRef(0);
  useEffect(() => {
    const mounted = ++generation.current;
    return () => {
      // StrictMode can reacquire this same session before the microtask runs.
      queueMicrotask(() => {
        if (generation.current === mounted) demo.composer.runtime.dispose();
      });
    };
  }, [demo]);
  return (
    <ComposerProvider composer={demo.composer}>
      {visit?.presentation === "push" ? (
        <ScreenOutlet visit={visit} />
      ) : (
        <SafeAreaView edges={["top"]} style={{ flex: 1 }}>
          <ScrollView>
            {visit ? (
              <ScreenOutlet visit={visit} />
            ) : (
              <>
                <RouteStop model={demo.model} paymentId={demo.paymentId} />
                <DeviceSettings />
              </>
            )}
          </ScrollView>
        </SafeAreaView>
      )}
    </ComposerProvider>
  );
}

const meta = {
  title: "Framework/Cobranza",
  parameters: { layout: "fullscreen", ownsScroll: true, ownsTopInset: true },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const Pago: Story = { render: () => <Demo /> };
export const Socio: Story = { render: () => <Demo entry="member" /> };
export const SinRed: Story = { render: () => <Demo online={false} /> };
export const Cuenta: Story = { render: () => <Demo details /> };
export const SinCuenta: Story = { render: () => <Demo details withAccount={false} /> };
export const Errores: Story = { render: () => <FailedPayments /> };
export const Modulos: Story = { render: () => <Modules /> };
