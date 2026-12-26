import { Subscriber } from "@sincpro/client-framework";

import type { DomainModule } from "./domain_module";

/** The kernel and offline scenarios must agree on which Commands the queue may deliver. */
export function moduleSubscriber(modules: readonly DomainModule[]): Subscriber {
  const commands = [...new Set(modules.flatMap((module) => module.consumes()))];
  const subscriber = new Subscriber("mobile", { commands });
  for (const module of modules) {
    for (const boundedContext of module.boundedContexts()) subscriber.addBus(boundedContext);
  }
  return subscriber;
}
