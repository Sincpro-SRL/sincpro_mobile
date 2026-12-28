import type { ChangeFeed } from "@sincpro/client-framework";
import { fromRows, type Resource, resource } from "@sincpro/criteria";
import {
  recordAction,
  type RecordActionScope,
  recordPoint,
  type RecordWorkspace,
} from "@sincpro/mobile/records";
import {
  type RecordBlock,
  RecordScreen,
  useRecordBlock,
  useRecordWorkspace,
} from "@sincpro/mobile/ui/records";
import { Form } from "@sincpro/mobile-ui/Form";
import { Typography } from "@sincpro/mobile-ui/Typography";
import { useEffect, useMemo, useState } from "react";
import { View } from "react-native";

import { amount, type collections, type Due, type Payment } from "./model";

type Model = ReturnType<typeof collections>;
type Common = { model: Model; feed: ChangeFeed; onBack?: () => void; online: boolean };
const dueKey = (row: Due) => row.id;
function Dues({
  model,
  block,
  row,
  onSeeAll,
}: {
  model: Model;
  block: RecordBlock<Payment, string, { name: string }>;
  row: Payment;
  onSeeAll?: (source: Resource<Due>) => void;
}) {
  const removals = useMemo(
    () => new Map(row.dues.map((due) => [due, [model.remove(due)]])),
    [model, row],
  );
  const source = useMemo(() => resource(fromRows(row.dues, { identity: "id" })), [row]);
  return (
    <RecordScreen.Related
      entity="billing.Due"
      getKey={dueKey}
      onSeeAll={onSeeAll}
      previewCount={onSeeAll ? 3 : row.dues.length || 1}
      source={source}
      title="Cuotas"
      workspace={block.workspace}
    >
      {(due) => (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
          }}
        >
          <Typography.Text>
            {due.label} · {amount(due.cents)}
          </Typography.Text>
          <RecordScreen.Actions
            inline
            offers={block.offers(...(removals.get(due) ?? []))}
            workspace={block.workspace}
          />
        </View>
      )}
    </RecordScreen.Related>
  );
}

export function Collection({
  actionScope,
  model,
  feed,
  entry = "payment",
  paymentId,
  onBack,
  onSeeAll,
  online,
}: Common & {
  actionScope?: RecordActionScope;
  paymentId: string;
  entry?: "payment" | "member";
  onSeeAll?: (source: Resource<Due>) => void;
}) {
  const workspace = useRecordWorkspace(feed, actionScope);
  useEffect(() => workspace.setOnline(online), [workspace, online]);
  const payment = useRecordBlock(workspace, model.payments, paymentId);
  const member = useRecordBlock(workspace, model.members, payment.state?.record?.memberId);
  const [editing, setEditing] = useState(false);
  const edit = useMemo(
    () =>
      recordAction(model.members, {
        id: "rename",
        label: "Editar socio",
        primary: true,
        when: () => !editing,
        run: () => setEditing(true),
      }),
    [model, editing],
  );
  const summary = (
    <RecordScreen.Aggregate block={payment}>
      {({ record }) => (
        <>
          <Typography.Heading>{amount(record.total())}</Typography.Heading>
          <Typography.Text>
            {record.name} · {record.approved ? "Aprobado" : "Pendiente de aprobación"}
          </Typography.Text>
        </>
      )}
    </RecordScreen.Aggregate>
  );
  const person = (
    <RecordScreen.Aggregate
      absent={
        payment.state?.record ? <Typography.Text>Sin socio asociado</Typography.Text> : null
      }
      block={member}
    >
      {({ record, draft, change, error, disabled }) =>
        editing ? (
          <Form.Input
            editable={!disabled}
            error={error("name")}
            label="Nombre"
            onChangeText={(name) => change({ name })}
            value={draft.name}
          />
        ) : (
          <Typography.Text>{record.name}</Typography.Text>
        )
      }
    </RecordScreen.Aggregate>
  );
  return (
    <RecordScreen.Root
      actions={[...payment.offers(model.approve), ...member.offers(edit)]}
      entry={entry === "member" ? member.target : payment.target}
      onBack={onBack}
      title="Cobranza"
      workspace={workspace}
    >
      {entry === "member" ? (
        <>
          {person}
          {summary}
        </>
      ) : (
        <>
          {summary}
          {person}
        </>
      )}
      {payment.state?.record ? (
        <Dues block={payment} model={model} onSeeAll={onSeeAll} row={payment.state.record} />
      ) : null}
    </RecordScreen.Root>
  );
}

const sections = recordPoint<{ render: (w: RecordWorkspace, id: string) => React.ReactNode }>(
  "member.details",
);
function AccountEditor({
  workspace,
  model,
  id,
}: {
  workspace: RecordWorkspace;
  model: Model;
  id: string;
}) {
  const account = useRecordBlock(workspace, model.accounts, id);
  return (
    <RecordScreen.Aggregate block={account}>
      {({ draft, change, error, disabled }) => (
        <Form.Input
          editable={!disabled}
          error={error("name")}
          label="Nombre de cuenta"
          onChangeText={(name) => change({ name })}
          value={draft.name}
        />
      )}
    </RecordScreen.Aggregate>
  );
}

export function MemberDetails({
  feed,
  model,
  online,
  onBack,
  memberId,
  withAccount = false,
}: Common & { memberId: string; withAccount?: boolean }) {
  const workspace = useRecordWorkspace(feed);
  useEffect(() => workspace.setOnline(online), [workspace, online]);
  const member = useRecordBlock(workspace, model.members, memberId);
  const accountId = member.state?.record?.accountId;
  const pieces = sections.collect(
    withAccount
      ? [
          sections.add({
            id: "account",
            render: (w, id) => (
              <RecordScreen.Disclosure title="cuenta">
                <AccountEditor id={id} model={model} workspace={w} />
              </RecordScreen.Disclosure>
            ),
          }),
        ]
      : [],
  );
  return (
    <RecordScreen.Root onBack={onBack} title="Datos del socio" workspace={workspace}>
      <RecordScreen.Aggregate block={member}>
        {({ draft, change, error, disabled }) => (
          <Form.Input
            editable={!disabled}
            error={error("name")}
            label="Nombre del socio"
            onChangeText={(name) => change({ name })}
            value={draft.name}
          />
        )}
      </RecordScreen.Aggregate>
      {accountId ? (
        <RecordScreen.Added pieces={pieces}>
          {(piece) => piece.render(workspace, accountId)}
        </RecordScreen.Added>
      ) : null}
    </RecordScreen.Root>
  );
}
