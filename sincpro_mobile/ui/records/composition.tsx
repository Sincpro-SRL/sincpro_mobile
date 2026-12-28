import type { ChangeFeed } from "@sincpro/client-framework";
import type { Resource } from "@sincpro/criteria";
import {
  actionMenu,
  offerId,
  type RecordAction,
  type RecordActionScope,
  type RecordDelivery,
  type RecordKey,
  type RecordOffer,
  type RecordTarget,
  type RecordView,
  RecordWorkspace,
  sameOffer,
  targetId,
} from "@sincpro/mobile/records";
import { Actions } from "@sincpro/mobile-ui/Actions";
import { Dialog } from "@sincpro/mobile-ui/Dialog";
import { ErrorBoundary, Feedback } from "@sincpro/mobile-ui/Feedback";
import { Form } from "@sincpro/mobile-ui/Form";
import { Typography } from "@sincpro/mobile-ui/Typography";
import { FormViewV2 } from "@sincpro/mobile-ui/views/FormViewV2";
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Keyboard, View } from "react-native";

import { useListing } from "./hooks";
import type { RecordFields } from "./RecordScreen";

export function useRecordWorkspace(feed?: ChangeFeed, actions?: RecordActionScope) {
  const workspace = useMemo(() => new RecordWorkspace(feed, actions), [feed, actions]);
  useEffect(() => workspace.retain(), [workspace]);
  return workspace;
}
export function useWorkspaceState(workspace: RecordWorkspace) {
  return useSyncExternalStore(workspace.subscribe, workspace.snapshot, workspace.snapshot);
}
export function useRecordDelivery(delivery: RecordDelivery, id: string | undefined) {
  useEffect(() => {
    void delivery.track(id);
    return () => delivery.dispose();
  }, [delivery, id]);
  const state = useSyncExternalStore(
    delivery.subscribe,
    delivery.snapshot,
    delivery.snapshot,
  );
  return state.id === id
    ? state
    : { id, status: id === undefined ? ("local" as const) : ("reading" as const) };
}

export function useRecordBlock<T extends object, K extends RecordKey, D extends object>(
  workspace: RecordWorkspace,
  view: RecordView<T, K, D>,
  id: K | null | undefined,
) {
  const screen = useWorkspaceState(workspace);
  useEffect(() => {
    if (id != null) return workspace.mount(view, id);
  }, [workspace, view, id]);
  const readSession = () => (id == null ? undefined : workspace.reading(view, id));
  const session = useSyncExternalStore(workspace.subscribe, readSession, readSession);
  const readState = () => session?.snapshot();
  const state = useSyncExternalStore(workspace.subscribe, readState, readState);
  const target = id == null ? undefined : view.target(id);
  const busy =
    screen.saving ||
    screen.leaving ||
    !!screen.pending ||
    state?.status === "saving" ||
    state?.status === "loading" ||
    !!(target && screen.running.includes(targetId(target)));
  const record = state?.record;
  function offers(...actions: RecordAction<T>[]) {
    return record ? actions.flatMap((action) => action.offer(record) ?? []) : [];
  }
  return { workspace, view, target, session, state, busy, offers };
}
export type RecordBlock<T extends object, K extends RecordKey, D extends object> = ReturnType<
  typeof useRecordBlock<T, K, D>
>;

function Aggregate<T extends object, K extends RecordKey, D extends object>({
  block,
  children,
  absent,
  title,
}: {
  block: RecordBlock<T, K, D>;
  title?: string;
  absent?: ReactNode;
  children: (fields: RecordFields<T, D>) => ReactNode;
}) {
  const { state, session, busy, view, target } = block;
  if (!target) return absent ?? null;
  if (state?.status === "failed")
    return (
      <Feedback.Error
        message={`No se pudo leer ` + view.title}
        onRetry={() => void session?.reload()}
      />
    );
  if (!state?.record || !state.draft || !session)
    return <Feedback.SkeletonLayout variant="record" />;
  const conflict = state.failure?.kind === "conflict";
  const blocked = conflict
    ? "Recargá el registro antes de guardar."
    : state.issues[0]?.message;
  return (
    <FormViewV2.Content.Group title={title ?? view.title}>
      <View className="gap-3">
        {state.stale || state.refreshError !== undefined || conflict ? (
          <Feedback.Banner
            action={
              <Actions.Button
                disabled={busy}
                onPress={async () => {
                  if (
                    !state.dirty ||
                    (await Dialog.requestConfirmation({
                      title: "Descartar y recargar",
                      message: view.title,
                      destructive: true,
                    }))
                  ) {
                    await session.reload();
                    if (session.snapshot().pending?.kind === "reload")
                      await session.resolve("discard");
                  }
                }}
                title="Recargar"
                variant="link"
              />
            }
            message="Hay cambios pendientes de revisar."
            tone="warning"
          />
        ) : null}
        {children({
          record: state.record,
          draft: state.draft,
          disabled: busy,
          change: (patch) => session.change(patch),
          error: (path) => state.issues.find((i) => i.id === path)?.message,
        })}
        {state.dirty ? (
          <Form.DirtyActions
            blocked={blocked}
            error={
              state.failure && !blocked
                ? "No se pudo guardar. Revisá los cambios."
                : undefined
            }
            onDiscard={() => session.discard()}
            onSave={() => {
              Keyboard.dismiss();
              void session.save();
            }}
            saveLabel={"Guardar " + view.title}
            saving={busy}
          />
        ) : null}
      </View>
    </FormViewV2.Content.Group>
  );
}

function useActionPress(workspace: RecordWorkspace, offers: readonly RecordOffer[]) {
  const live = useRef<readonly RecordOffer[]>(offers);
  useLayoutEffect(() => {
    live.current = offers;
    const release = workspace.watchOffers(offers);
    return () => {
      release();
      live.current = [];
    };
  }, [workspace, offers]);
  return async function press(offer: RecordOffer) {
    if (offer.danger || offer.confirmation) {
      const confirmed = await Dialog.requestConfirmation({
        title: offer.label,
        message: offer.confirmation ?? offer.group,
        destructive: offer.danger,
      });
      if (!confirmed) return;
    }
    const current = live.current.find((o) => sameOffer(o, offer));
    if (current && workspace.available(current)) await workspace.run(offer);
  };
}

function RecordActions({
  workspace,
  offers,
  entry,
  inline = false,
}: {
  workspace: RecordWorkspace;
  offers: readonly RecordOffer[];
  entry?: RecordTarget;
  inline?: boolean;
}) {
  const state = useWorkspaceState(workspace);
  const { primary, more } = actionMenu(offers, entry);
  const [expanded, setExpanded] = useState(false);
  const selected = useRef<RecordOffer | undefined>(undefined);
  const reason = (offer: RecordOffer) =>
    offer.blocked ??
    (offer.requiresNetwork && !state.online ? "Requiere conexión" : undefined);
  const press = useActionPress(workspace, offers);
  const button = (o: RecordOffer) => (
    <Actions.Button
      disabled={!workspace.available(o, state)}
      key={offerId(o)}
      onPress={() => void press(o)}
      title={[o.label, reason(o)].filter(Boolean).join(" · ")}
      variant={o.danger ? "outlineDanger" : inline ? "link" : "primary"}
    />
  );
  if (inline && state.dirty.length) return null;
  if (inline)
    return (
      <View className="gap-2">{[...more, ...(primary ? [primary] : [])].map(button)}</View>
    );
  return (
    <View className="gap-2">
      {primary ? button(primary) : null}
      {more.length ? (
        <Actions.Button
          onPress={() => setExpanded(true)}
          title={primary ? "Más acciones" : "Acciones"}
          variant="secondary"
        />
      ) : null}
      <Dialog.ActionSheet
        actions={more.map((o) => ({
          label: [o.group, o.label, reason(o)].filter(Boolean).join(" · "),
          destructive: o.danger,
          disabled: !workspace.available(o, state),
          onPress: () => {
            selected.current = o;
          },
        }))}
        onClose={() => setExpanded(false)}
        onClosed={() => {
          const action = selected.current;
          selected.current = undefined;
          if (action) void press(action);
        }}
        title="Acciones"
        visible={expanded}
      />
    </View>
  );
}

function Root({
  workspace,
  title,
  children,
  entry,
  actions = [],
  onBack,
  header,
  footer,
}: {
  workspace: RecordWorkspace;
  title: string;
  children: ReactNode;
  entry?: RecordTarget;
  actions?: readonly RecordOffer[];
  onBack?: () => void;
  header?: ReactNode;
  footer?: ReactNode;
}) {
  const state = useWorkspaceState(workspace);
  useEffect(() => {
    if (state.pending) Keyboard.dismiss();
  }, [state.pending]);
  const choice = useRef<"discard" | "save" | undefined>(undefined);
  const [closing, setClosing] = useState(false);
  return (
    <FormViewV2.Root
      item={workspace}
      name={title}
      onBack={
        onBack
          ? () => {
              Keyboard.dismiss();
              void workspace.request(onBack);
            }
          : undefined
      }
    >
      <FormViewV2.Header>{header}</FormViewV2.Header>
      <FormViewV2.Content withMargin>
        <View className="gap-3 pt-4">
          {!state.online ? (
            <Feedback.Banner
              message="Sin conexión. Algunas acciones requieren red."
              tone="warning"
            />
          ) : null}
          {children}
        </View>
      </FormViewV2.Content>
      {state.problem || footer || actions.length || state.dirty.length ? (
        <FormViewV2.Footer>
          {state.problem ? (
            <Feedback.Banner
              action={
                <Actions.Button
                  onPress={() => workspace.clearProblem(state.problem)}
                  title={state.problems.length > 1 ? "Cerrar y ver siguiente" : "Cerrar"}
                  variant="link"
                />
              }
              message={
                state.problem.failure.kind === "conflict"
                  ? "El registro cambió. Revisá los datos antes de reintentar."
                  : "No se pudo completar la acción."
              }
              title={
                state.problem.group +
                " #" +
                state.problem.target.key +
                " · " +
                state.problem.label
              }
              tone="danger"
            />
          ) : null}
          {state.dirty.length ? (
            <Actions.Button
              disabled={state.saving}
              onPress={() => {
                Keyboard.dismiss();
                void workspace.request(() => {});
              }}
              title="Revisar cambios"
              variant="link"
            />
          ) : (
            (footer ?? <RecordActions entry={entry} offers={actions} workspace={workspace} />)
          )}
        </FormViewV2.Footer>
      ) : null}
      <Dialog.ActionSheet
        actions={[
          {
            label: "Guardar y continuar",
            onPress: () => {
              choice.current = "save";
            },
          },
          {
            label: "Descartar cambios",
            destructive: true,
            onPress: () => {
              choice.current = "discard";
            },
          },
        ]}
        cancelLabel="Seguir editando"
        onClose={() => setClosing(true)}
        onClosed={() => {
          const picked = choice.current;
          choice.current = undefined;
          setClosing(false);
          if (picked) void workspace.resolve(picked);
          else workspace.cancel();
        }}
        title={"Cambios sin guardar · " + (state.pending?.title ?? "")}
        visible={!!state.pending && !closing && !state.saving}
      />
    </FormViewV2.Root>
  );
}

export function useRelatedRecords<T extends object, K extends RecordKey>(
  workspace: RecordWorkspace,
  entity: string,
  source: Resource<T>,
  key: (row: T) => K,
  limit = 3,
) {
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new RangeError("Invalid preview count");
  const listing = useListing(source, key, { pagination: { limit }, count: "exact" });
  const refresh = useEffectEvent(() => void listing.reload());
  useEffect(() => workspace.watch(entity, () => refresh()), [workspace, entity, source]);
  return listing;
}
function Related<T extends object, K extends RecordKey>({
  workspace,
  entity,
  source,
  getKey,
  title,
  children,
  previewCount,
  onSeeAll,
  emptyLabel = "Sin registros",
}: {
  workspace: RecordWorkspace;
  entity: string;
  source: Resource<T>;
  getKey: (row: T) => K;
  title: string;
  children: (row: T) => ReactNode;
  previewCount?: number;
  onSeeAll?: (source: Resource<T>) => void;
  emptyLabel?: string;
}) {
  const listing = useRelatedRecords(workspace, entity, source, getKey, previewCount);
  return (
    <FormViewV2.Content.Group title={title}>
      <View className="gap-2">
        {listing.status === "failed" ? (
          <Feedback.Error
            message="No se pudo actualizar."
            onRetry={() => void listing.reload()}
          />
        ) : null}
        {listing.rows.map((row) => (
          <View key={targetId({ entity, key: getKey(row) })}>{children(row)}</View>
        ))}
        {!listing.rows.length &&
        (listing.status === "idle" || listing.status === "loading") ? (
          <Feedback.SkeletonLayout variant="list" />
        ) : null}
        {!listing.rows.length && listing.status === "ready" ? (
          <Typography.Text>{emptyLabel}</Typography.Text>
        ) : null}
        {onSeeAll && listing.hasMore ? (
          <Actions.Button
            onPress={() => void workspace.request(() => onSeeAll(source))}
            title="Ver todos"
            variant="link"
          />
        ) : null}
      </View>
    </FormViewV2.Content.Group>
  );
}

function Disclosure({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <View>
      <Actions.Button
        onPress={() => setOpen(!open)}
        title={open ? "Ocultar " + title : "Ver " + title}
        variant="link"
      />
      {open ? children : null}
    </View>
  );
}
function Added<T extends { id: string }>({
  pieces,
  children,
  onError,
}: {
  pieces: readonly T[];
  children: (piece: T) => ReactNode;
  onError?: (id: string, error: Error) => void;
}) {
  return (
    <>
      {pieces.map((piece) => (
        <ErrorBoundary
          fallback={(_error, retry) => (
            <Feedback.Error message="Sección no disponible" onRetry={retry} />
          )}
          key={piece.id}
          onError={(error) => onError?.(piece.id, error)}
        >
          <Contribution piece={piece}>{children}</Contribution>
        </ErrorBoundary>
      ))}
    </>
  );
}
function Contribution<T>({
  piece,
  children,
}: {
  piece: T;
  children: (piece: T) => ReactNode;
}) {
  return children(piece);
}
export const recordParts = {
  Root,
  Aggregate,
  Related,
  Actions: RecordActions,
  Added,
  Disclosure,
};
