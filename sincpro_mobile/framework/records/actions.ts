import type { Command, CommandBus } from "@sincpro/client-framework";

import type { RecordKey, Records } from "./definition";

export interface RecordTarget {
  readonly entity: string;
  readonly key: RecordKey;
}
export function targetId({ entity, key }: RecordTarget) {
  if (!entity.trim() || (typeof key === "number" && !Number.isFinite(key)))
    throw new Error("Invalid record target");
  return JSON.stringify([entity, key]);
}

export function recordView<T extends object, K extends RecordKey, D extends object>(
  entity: string,
  records: Records<T, K, D>,
  options: { title?: string; announcesWrites?: boolean } = {},
) {
  return {
    entity,
    records,
    title: options.title ?? entity,
    announcesWrites: options.announcesWrites ?? false,
    target: (key: K): RecordTarget => ({ entity, key }),
  };
}
export type RecordView<T extends object, K extends RecordKey, D extends object> = ReturnType<
  typeof recordView<T, K, D>
>;

export interface RecordOffer {
  readonly id: string;
  readonly target: RecordTarget;
  readonly group: string;
  readonly subject: object;
  readonly action: symbol;
  readonly label: string;
  readonly primary?: boolean;
  readonly danger?: boolean;
  readonly confirmation?: string;
  readonly requiresNetwork?: boolean;
  readonly blocked?: string;
  readonly current: () => boolean;
  execute(): Promise<readonly RecordTarget[]>;
}
export type ActionSpec<T, R> = {
  id: string;
  label: string | ((row: T) => string);
  primary?: boolean;
  danger?: boolean;
  requiresNetwork?: boolean;
  when?: (row: T) => boolean;
  blocked?: (row: T) => string | undefined;
  confirm?: (row: T) => string;
  affects?: (row: T, result: R) => readonly RecordTarget[];
} & (
  | { command: (row: T) => Command<R>; bus?: CommandBus; run?: never }
  | { run: (row: T) => Promise<R> | R; command?: never }
);
export interface RecordAction<T> {
  offer(row: T, current?: () => boolean): RecordOffer | undefined;
}

export function recordAction<T extends object, K extends RecordKey, R>(
  view: {
    entity: string;
    title: string;
    announcesWrites?: boolean;
    records: { key: (row: T) => K; bus: CommandBus };
  },
  definition: ActionSpec<NoInfer<T>, R>,
): RecordAction<T> {
  const spec = { ...definition },
    action = Symbol(spec.id);
  return {
    offer(row, current = () => true) {
      if (spec.when && !spec.when(row)) return undefined;
      const target = { entity: view.entity, key: view.records.key(row) };
      const labelOf = () => (typeof spec.label === "function" ? spec.label(row) : spec.label);
      const label = labelOf(),
        confirmation = spec.confirm?.(row);
      return {
        target,
        subject: row,
        action,
        group: view.title,
        id: spec.id,
        label,
        primary: spec.primary,
        danger: spec.danger,
        requiresNetwork: spec.requiresNetwork,
        blocked: spec.blocked?.(row),
        confirmation,
        current: () =>
          current() &&
          (spec.when?.(row) ?? true) &&
          !spec.blocked?.(row) &&
          view.records.key(row) === target.key &&
          labelOf() === label &&
          spec.confirm?.(row) === confirmation,
        async execute() {
          const result = spec.command
            ? await (spec.bus ?? view.records.bus).execute(spec.command(row))
            : await spec.run(row);
          return (
            spec.affects?.(row, result) ??
            (spec.command && !view.announcesWrites ? [target] : [])
          );
        },
      };
    },
  };
}
export function offerId(offer: RecordOffer) {
  return JSON.stringify([targetId(offer.target), offer.id]);
}

/** The values someone confirmed must still describe the same action on the same row. */
export function sameOffer(a: RecordOffer, b: RecordOffer) {
  return (
    a.action === b.action &&
    a.subject === b.subject &&
    offerId(a) === offerId(b) &&
    a.label === b.label &&
    a.confirmation === b.confirmation &&
    a.danger === b.danger &&
    a.group === b.group &&
    a.requiresNetwork === b.requiresNetwork
  );
}

export function actionMenu(offers: readonly RecordOffer[], entry?: RecordTarget) {
  if (new Set(offers.map(offerId)).size !== offers.length)
    throw new Error("Duplicate record action");
  const candidates = offers.filter((o) => o.primary && !o.danger && !o.blocked);
  const primary =
    (entry && candidates.find((o) => targetId(o.target) === targetId(entry))) ??
    candidates[0];
  const more = offers
    .filter((o) => o !== primary)
    .sort((a, b) => Number(!!a.danger) - Number(!!b.danger));
  return { primary, more };
}
