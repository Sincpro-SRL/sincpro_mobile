import type { ComponentType } from "react";

import type { MobileRuntime } from "./runtime";

export interface ScreenProps<P, R = void> {
  readonly params: P;
  readonly signal: AbortSignal;
  /** Save only permitted draft data, synchronously, before losing the view within this session. */
  onRevoke(listener: () => void): () => void;
  finish(result: R): void;
  cancel(): void;
}

export interface ScreenToken {
  readonly id: string;
  readonly presentation: string;
  readonly decode?: (raw: unknown) => unknown;
  readonly allows: (runtime: MobileRuntime, params: unknown) => boolean;
}

export interface ScreenBinding {
  readonly screen: ScreenToken;
  /** Optional when the host supplies its own renderer. */
  readonly view?: ComponentType<ScreenProps<never, never>>;
}

export interface MenuItem {
  readonly id: string;
  readonly label: string;
  readonly group?: string;
  readonly screen: ScreenToken;
  readonly params: unknown;
}

declare const signature: unique symbol;
export interface ScreenRef<P, R> extends ScreenToken {
  readonly [signature]?: (params: P, result: R) => [P, R];
}
export interface Screen<P, R = void> extends ScreenRef<P, R> {
  bind(view?: ComponentType<ScreenProps<P, R>>): ScreenBinding;
  item(item: { id: string; label: string; group?: string; params: P }): MenuItem;
}

export function defineScreen<P = void, R = void>(
  id: string,
  options: {
    presentation?: string;
    decode?: (raw: unknown) => P;
    allowed?: (runtime: MobileRuntime, params: P) => boolean;
  } = {},
): Screen<P, R> {
  if (!id.trim()) throw new Error("Missing screen id");
  const { allowed, decode, presentation = "push" } = options;
  const screen: Screen<P, R> = {
    id,
    presentation,
    decode,
    allows: (runtime, params) => allowed?.(runtime, params as P) ?? true,
    bind(view) {
      return Object.freeze({ screen, view: view as ScreenBinding["view"] });
    },
    item(item) {
      return Object.freeze({ ...item, screen });
    },
  };
  return Object.freeze(screen);
}

export interface ScreenVisit {
  readonly key: string;
  readonly id: string;
  readonly presentation: string;
  readonly signal: AbortSignal;
  props<P, R>(screen: ScreenRef<P, R>): ScreenProps<P, R>;
  /** Close via the host, or acknowledge a native dismissal that already happened. */
  cancel(): void;
  removed(): void;
}

export interface MobileRouter {
  present(visit: ScreenVisit): void;
  dismiss(visit: ScreenVisit): void;
}
