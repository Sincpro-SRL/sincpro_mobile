import { DomainException } from "@sincpro/mobile/exceptions";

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
  constructor(
    private readonly authenticate: (owner: Operator) => Promise<Grant<P>>,
    private readonly now: () => number = Date.now,
  ) {}

  lock() {
    this.generation++;
    this.grant = undefined;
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
  }

  private checkExpiry(expiry?: number) {
    if (expiry !== undefined && (!Number.isFinite(expiry) || expiry <= this.now()))
      throw new OfflineAccessDenied();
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
