import { DomainException } from "@sincpro/mobile/exceptions";

import { SessionGeneration } from "../service_session";

export interface Operator {
  readonly company: string;
  readonly register: string;
  readonly user: string;
}

export interface Grant<P extends string> extends Operator {
  readonly permissions: readonly P[];
  readonly expiresAt?: number;
}

export class OfflineAccessDenied extends DomainException {
  static readonly failureKind = "permission_denied";
  constructor() {
    super("Offline session locked, expired or unauthorized");
  }
}

export function ownerKey(owner: Operator) {
  const parts = [owner.company, owner.register, owner.user];
  if (!parts.every((value) => typeof value === "string" && value.trim()))
    throw new OfflineAccessDenied();
  return JSON.stringify(parts);
}

export interface OfflineAccess {
  readonly owner: Readonly<Operator>;
  check(): void;
}

/** The host authenticates locally and keeps credentials outside the session. */
export class OfflineSession<P extends string> {
  private grant?: Grant<P>;
  private generation = 0;
  private readonly activity = new SessionGeneration();
  readonly snapshot = this.activity.snapshot;
  readonly subscribe = this.activity.subscribe;
  private expiryTimer?: ReturnType<typeof setTimeout>;

  private expireAt(expiry: number, generation: number) {
    if (generation !== this.generation) return;
    const remaining = expiry - this.now();
    if (remaining <= 0) {
      this.lock();
      return;
    }
    this.expiryTimer = setTimeout(
      () => this.expireAt(expiry, generation),
      Math.min(remaining, 2147483647),
    );
    this.expiryTimer.unref?.();
  }
  constructor(
    private readonly authenticate: (owner: Operator) => Promise<Grant<P>>,
    private readonly now: () => number = Date.now,
  ) {}

  lock() {
    this.generation++;
    this.grant = undefined;
    clearTimeout(this.expiryTimer);
    this.activity.change(false);
  }

  async unlock(owner: Operator) {
    this.lock();
    const generation = this.generation;
    const key = ownerKey(owner);
    const grant = await this.authenticate(
      Object.freeze({ company: owner.company, register: owner.register, user: owner.user }),
    );
    if (generation !== this.generation || key !== ownerKey(grant))
      throw new OfflineAccessDenied();
    const { company, register, user, permissions, expiresAt } = grant;
    this.checkExpiry(expiresAt);
    this.grant = { company, register, user, permissions: [...permissions], expiresAt };
    this.activity.change(true);
    if (expiresAt !== undefined) this.expireAt(expiresAt, generation);
  }

  private checkExpiry(expiry?: number) {
    if (expiry !== undefined && (!Number.isFinite(expiry) || expiry <= this.now()))
      throw new OfflineAccessDenied();
  }

  owns(owner: unknown): boolean {
    const grant = this.grant;
    if (
      !grant ||
      !owner ||
      typeof owner !== "object" ||
      (grant.expiresAt !== undefined && grant.expiresAt <= this.now())
    )
      return false;
    const candidate = owner as Partial<Operator>;
    return (
      grant.company === candidate.company &&
      grant.register === candidate.register &&
      grant.user === candidate.user
    );
  }

  require(permission: P, owner: Operator): OfflineAccess {
    const grant = this.grant;
    if (
      !grant ||
      ownerKey(owner) !== ownerKey(grant) ||
      !grant.permissions.includes(permission)
    )
      throw new OfflineAccessDenied();
    const { company, register, user } = grant;
    const check = () => {
      if (this.grant !== grant) throw new OfflineAccessDenied();
      this.checkExpiry(grant.expiresAt);
    };
    check();
    return Object.freeze({ owner: Object.freeze({ company, register, user }), check });
  }
}
