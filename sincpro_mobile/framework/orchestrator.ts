import { logger } from "@sincpro/client-framework";
import { eventStore } from "@sincpro/mobile/adapters/repositories/sqlite_event_store";
import { cron } from "@sincpro/mobile/entrypoints/cron/Cron";
import { eventDelivery } from "@sincpro/mobile/infrastructure/events/delivery";
import { AppState, AppStateStatus } from "react-native";

import type { Kernel } from "./kernel";
import { applicationSession } from "./service_session";

type AppStateCallback = (state: AppStateStatus) => void;

class Orchestrator {
  private kernel: Kernel | null = null;
  private authenticated = false;
  private activeDomains = new Set<string>();
  private sharedKeys = new Set<string>();
  private appStateSubscription: (() => void) | null = null;
  private appStateCallbacks: AppStateCallback[] = [];
  private mutex: Promise<void> = Promise.resolve();

  configure(kernel: Kernel): void {
    this.kernel = kernel;
    this.authenticated = false;
    this.sharedKeys = new Set(kernel.sharedKeys());
    this.activeDomains = new Set(kernel.keys());
  }

  private requireKernel(): Kernel {
    if (!this.kernel) {
      throw new Error("Orchestrator not configured. Call createApp() first.");
    }
    return this.kernel;
  }

  private async withMutex<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.mutex;
    let release!: () => void;
    this.mutex = new Promise((resolve) => (release = resolve));
    try {
      await previous;
      return await operation();
    } finally {
      release();
    }
  }

  /**
   * Who hears events is the active domains' `Subscriber`; whether one that needs a session may go
   * is the session's. Nothing is awaited: a use case the queue is running may call this.
   */
  private listenToActiveDomains(): void {
    eventDelivery.listen(this.requireKernel().subscriberFor(this.activeDomains));
    eventDelivery.setSession(this.authenticated);
  }

  /** Who hears, then what waits is delivered. */
  private async orchestrateQueue(): Promise<void> {
    this.listenToActiveDomains();
    await eventDelivery.drain();
  }

  private async orchestrateCron(): Promise<void> {
    await cron.sync(
      this.activeDomains,
      this.authenticated,
      this.requireKernel().cronsByKey(),
    );
  }

  private async restoreConsistency(): Promise<void> {
    await this.orchestrateQueue();
    await this.orchestrateCron();
  }

  private initAppStateWatcher(): void {
    if (this.appStateSubscription) return;
    const subscription = AppState.addEventListener("change", async (state) => {
      if (state === "active") {
        await this.restoreConsistency();
        await this.requireKernel().runHook("onForeground");
      }
      this.appStateCallbacks.forEach((callback) => callback(state));
    });
    this.appStateSubscription = () => subscription.remove();
  }

  async bootstrap(): Promise<void> {
    await this.requireKernel().bootstrap();
    eventDelivery.start();
    await this.orchestrateQueue();
    await this.orchestrateCron();
    this.initAppStateWatcher();
    logger.info("[Orchestrator] Infrastructure ready");
    await this.requireKernel().runHook("onStart");
  }

  async authenticateSession(): Promise<void> {
    this.authenticated = true;
    applicationSession.change(true);
    await this.orchestrateQueue();
    await this.orchestrateCron();
    await this.requireKernel().runHook("onLogin");
  }

  async restoreSession(): Promise<void> {
    this.authenticated = true;
    applicationSession.change(true);
    await this.orchestrateQueue();
    await this.orchestrateCron();
    await this.requireKernel().runHook("onLogin");
  }

  async unauthenticateSession(cleanData: boolean = false): Promise<void> {
    this.authenticated = false;
    eventDelivery.setSession(false);
    applicationSession.change(false);
    await this.requireKernel().runHook("onLogout");
    await this.orchestrateQueue();
    await this.orchestrateCron();
    if (cleanData) {
      await eventStore.clear();
      await this.requireKernel().restartDatabase();
    }
  }

  async enableDomain(key: string): Promise<void> {
    if (this.activeDomains.has(key)) return;
    this.activeDomains.add(key);
    await this.withMutex(async () => {
      this.listenToActiveDomains();
      await this.orchestrateCron();
    });
    void eventDelivery.drain();
  }

  async disableDomain(key: string): Promise<void> {
    if (this.sharedKeys.has(key)) return;
    if (!this.activeDomains.has(key)) return;
    this.activeDomains.delete(key);
    await this.withMutex(async () => {
      this.listenToActiveDomains();
      await this.orchestrateCron();
    });
    void eventDelivery.drain();
  }

  isSessionAuthenticated(): boolean {
    return this.authenticated;
  }

  subscribeToAppState(callback: AppStateCallback): () => void {
    this.appStateCallbacks.push(callback);
    return () => {
      const index = this.appStateCallbacks.indexOf(callback);
      if (index > -1) {
        this.appStateCallbacks.splice(index, 1);
      }
    };
  }
}

export const orchestrator = new Orchestrator();
