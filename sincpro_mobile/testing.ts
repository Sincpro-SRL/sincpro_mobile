import {
  type BoundedContext,
  type ExecutionCompleted,
  type ExecutionFailed,
  type ExecutionStarted,
  memoryMessageStore,
  Publisher,
  storedQueue,
  type StoredQueueOptions,
} from "@sincpro/client-framework";

import type { MobileRouter, ScreenVisit } from "./composer";
import type { Notice, Notifier } from "./domain/notifier";
import type { DomainModule } from "./framework/domain_module";
import { moduleSubscriber } from "./framework/module_subscriber";

export function recordingNotifier(): Notifier & { readonly notices: readonly Notice[] } {
  const notices: Notice[] = [];
  return {
    notices,
    notify(notice) {
      notices.push(notice);
    },
  };
}

/** Copy registrations and supply or replace the ports for one scenario. Omitted values stay shared. */
export function testContext<D extends object, C extends object>(
  source: BoundedContext<D, C>,
  dependencies: Partial<NoInfer<D>> = {},
) {
  const bus = source.fresh();
  for (const name of Object.keys(dependencies) as (keyof D & string)[]) {
    const value = dependencies[name] as D[typeof name];
    let previous: D[typeof name];
    try {
      // Client 3.12 exposes dependencies through a proxy without a membership check.
      previous = source.deps[name];
    } catch (error) {
      if (
        !(error instanceof Error) ||
        error.message !== `Dependency is not registered: ${name}`
      )
        throw error;
      bus.addDependency(name, value);
      continue;
    }
    bus.addDependency(name, value, { replaces: previous });
  }
  const started: ExecutionStarted[] = [];
  const completed: ExecutionCompleted[] = [];
  const failed: ExecutionFailed[] = [];
  const stop = [
    bus.onStart((run) => started.push(run)),
    bus.onCompletion((run) => completed.push(run)),
    bus.onFailure((run) => failed.push(run)),
  ];
  return {
    bus,
    started,
    completed,
    failed,
    dispose() {
      for (const off of stop) off();
    },
  };
}

export interface ModuleIssue {
  kind:
    "duplicate-module" | "duplicate-migration" | "unhandled-command" | "ambiguous-command";
  module: string;
  name: string;
}

/** Check one active combination, including shared modules, without booting native services. */
export function moduleIssues(modules: readonly DomainModule[]): ModuleIssue[] {
  const issues: ModuleIssue[] = [];
  const keys = new Set<string>();
  const migrations = new Set<string>();
  const buses = new Set(modules.flatMap((module) => module.boundedContexts()));
  for (const module of modules) {
    if (keys.has(module.key))
      issues.push({ kind: "duplicate-module", module: module.key, name: module.key });
    keys.add(module.key);
    for (const migration of module.migrations()) {
      if (migrations.has(migration.name))
        issues.push({
          kind: "duplicate-migration",
          module: module.key,
          name: migration.name,
        });
      migrations.add(migration.name);
    }
    for (const command of module.consumes()) {
      const handlers = [...buses].filter((bus) => bus.handlerOf(command));
      if (handlers.length !== 1)
        issues.push({
          kind: handlers.length ? "ambiguous-command" : "unhandled-command",
          module: module.key,
          name: typeof command === "function" ? command.name : command.identity,
        });
    }
  }
  return issues;
}

export type DeliveryScenarioOptions = Pick<
  StoredQueueOptions,
  "policy" | "policyOf" | "ready" | "onSettled"
> & { online?: boolean };

export function testDelivery(
  modules: readonly DomainModule[],
  options: DeliveryScenarioOptions = {},
) {
  const { online: initial = true, ready, ...policy } = options;
  let online = initial;
  const store = memoryMessageStore();
  const subscriber = moduleSubscriber(modules);
  const queue = storedQueue({
    ...policy,
    store,
    subscriber,
    ready: (item) => online && (ready?.(item) ?? true),
  });
  return {
    store,
    subscriber,
    queue,
    publisher: new Publisher(queue),
    drain: () => queue.drain(),
    async setOnline(value: boolean) {
      online = value;
      if (value) await queue.drain();
    },
  };
}

/** Test the same screen contracts, with no navigation library or native bridge. */
export function memoryRouter(): MobileRouter & {
  readonly visits: readonly ScreenVisit[];
  back(): void;
} {
  const visits: ScreenVisit[] = [];
  return {
    visits,
    present(visit) {
      visits.push(visit);
    },
    dismiss(visit) {
      const index = visits.indexOf(visit);
      if (index >= 0) visits.splice(index, 1);
    },
    back() {
      visits.pop()?.removed();
    },
  };
}
