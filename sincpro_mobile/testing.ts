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

/** An independent registration table. Replace stateful dependencies for each scenario. */
export function testContext<D extends object, C extends object>(
  source: BoundedContext<D, C>,
  dependencies: Partial<NoInfer<D>> = {},
) {
  const bus = source.fresh();
  for (const name of Object.keys(dependencies) as (keyof D & string)[]) {
    bus.addDependency(name, dependencies[name] as D[typeof name], {
      replaces: source.deps[name],
    });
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
