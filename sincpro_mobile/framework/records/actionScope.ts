import { type Failure, failureOf } from "@sincpro/client-framework";

import { type RecordOffer, type RecordTarget, targetId } from "./actions";
import { SnapshotStore } from "./store";

export interface RecordProblem {
  readonly action: symbol;
  readonly target: RecordTarget;
  readonly actionId: string;
  readonly group: string;
  readonly label: string;
  readonly failure: Failure;
  readonly error: unknown;
}

export interface ActionState {
  running: readonly string[];
  problems: readonly RecordProblem[];
  problem?: RecordProblem;
}

export class ActionStore extends SnapshotStore<ActionState> {
  private readonly owners = new Map<string, symbol>();
  private readonly readers = new Map<symbol, (target: RecordTarget) => void>();
  followConflicts(owner: symbol, refresh: (target: RecordTarget) => void) {
    this.readers.set(owner, refresh);
    return () => this.readers.delete(owner);
  }
  runningFor(owner: symbol) {
    return [...this.owners.values()].includes(owner);
  }
  constructor(private readonly signal?: AbortSignal) {
    super({ running: [], problems: [] });
  }
  private readonly reset = () => {
    this.owners.clear();
    this.readers.clear();
    this.update({ running: [], problems: [], problem: undefined });
  };
  available(id: string) {
    return !this.signal?.aborted && !this.state.running.includes(id);
  }
  async run(
    owner: symbol,
    offer: RecordOffer,
    publish: (affected: readonly RecordTarget[]) => void,
    onConflict: () => void,
  ) {
    const id = targetId(offer.target);
    if (!this.available(id)) return false;
    if (!this.state.running.length && !this.state.problems.length)
      this.signal?.addEventListener("abort", this.reset, { once: true });
    this.owners.set(id, owner);
    this.update({ running: [...this.owners.keys()] });
    try {
      if (this.signal?.aborted) return false;
      const affected = await offer.execute();
      if (this.signal?.aborted) return true;
      publish(affected);
      this.clearProblem(this.problemFor(offer));
      return true;
    } catch (error) {
      if (this.signal?.aborted) return false;
      const failure = failureOf(error);
      const previous = this.problemFor(offer);
      const problem = {
        target: offer.target,
        action: offer.action,
        actionId: offer.id,
        group: offer.group,
        label: offer.label,
        error: this.signal ? undefined : error,
        failure: this.signal ? { ...failure, problem: undefined } : failure,
      };
      this.setProblems(
        previous
          ? this.state.problems.map((item) => (item === previous ? problem : item))
          : [...this.state.problems, problem],
      );
      if (failure.kind === "conflict" && !this.signal?.aborted) {
        onConflict();
        for (const [reader, refresh] of [...this.readers])
          if (reader !== owner) refresh(offer.target);
      }
      return false;
    } finally {
      this.owners.delete(id);
      if (!this.signal?.aborted) this.update({ running: [...this.owners.keys()] });
      this.releaseIfIdle();
    }
  }
  private releaseIfIdle() {
    if (!this.state.running.length && !this.state.problems.length)
      this.signal?.removeEventListener("abort", this.reset);
  }
  private problemFor(offer: RecordOffer) {
    const id = targetId(offer.target);
    return this.state.problems.find(
      (item) => item.action === offer.action && targetId(item.target) === id,
    );
  }
  private setProblems(problems: readonly RecordProblem[]) {
    this.update({ problems, problem: problems[0] });
  }
  clearProblem(problem: RecordProblem | undefined) {
    if (problem && this.state.problems.includes(problem)) {
      this.setProblems(this.state.problems.filter((item) => item !== problem));
      this.releaseIfIdle();
    }
  }
}
