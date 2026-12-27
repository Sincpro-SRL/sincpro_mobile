import { changeFeed } from "@sincpro/client-framework";
import { fromRows, resource } from "@sincpro/criteria";
import type { Entity } from "@sincpro/mobile/domain/entity";
import { StaleAggregate } from "@sincpro/mobile/exceptions";
import { installWebCrypto } from "@sincpro/mobile/infrastructure/web_crypto";
import type { Meta, StoryObj } from "@storybook/react-native";
import { useState } from "react";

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
