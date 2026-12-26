import {
  type BatchOptions,
  type BatchResult,
  type BatchStep,
  runBatch,
} from "@sincpro/client-framework";

import type { RecordKey } from "./definition";
import { SnapshotStore } from "./store";

export interface BatchState<K, R> {
  running: boolean;
  total: number;
  settled: number;
  remaining: readonly K[];
  result?: BatchResult<K, R>;
}
export class RecordBatch<K extends RecordKey, R = void> extends SnapshotStore<
  BatchState<K, R>
> {
  private controller?: AbortController;
  constructor() {
    super({ running: false, total: 0, settled: 0, remaining: [] });
  }
  cancel() {
    this.controller?.abort();
  }
  retry(
    step: BatchStep<K, R>,
    options?: Pick<BatchOptions<K, R>, "concurrency" | "stopOnFailure">,
  ) {
    return this.run(this.state.remaining, step, options);
  }
  async run(
    keys: readonly K[],
    step: BatchStep<K, R>,
    options: Pick<BatchOptions<K, R>, "concurrency" | "stopOnFailure"> = {},
  ) {
    if (this.state.running) throw new Error("A batch is already running");
    const items = [...new Set(keys)];
    const controller = new AbortController();
    this.controller = controller;
    this.update({
      running: true,
      total: items.length,
      settled: 0,
      remaining: items,
      result: undefined,
    });
    try {
      const result = await runBatch(items, step, {
        ...options,
        signal: controller.signal,
        onOutcome: (_, progress) => this.update({ settled: progress.settled }),
      });
      const remaining = result.outcomes
        .filter((outcome) => outcome.status !== "done")
        .map((outcome) => outcome.item);
      this.update({ result, remaining });
      return result;
    } finally {
      this.controller = undefined;
      this.update({ running: false });
    }
  }
}

export class RecordSelection<K extends RecordKey> extends SnapshotStore<{
  keys: readonly K[];
}> {
  constructor() {
    super({ keys: [] });
  }
  toggle(key: K) {
    const keys = new Set(this.state.keys);
    if (keys.has(key)) keys.delete(key);
    else keys.add(key);
    this.update({ keys: [...keys] });
  }
  selectAll(keys: readonly K[]) {
    this.update({ keys: [...new Set(keys)] });
  }
  clear() {
    this.update({ keys: [] });
  }
  reconcile(available: readonly K[]) {
    const visible = new Set(available);
    const keys = this.state.keys.filter((key) => visible.has(key));
    if (keys.length !== this.state.keys.length) this.update({ keys });
  }
}
