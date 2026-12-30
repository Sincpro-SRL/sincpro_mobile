import { BoundedContext, Command, servicesWith } from "@sincpro/client-framework";
import type { Criteria, Page } from "@sincpro/criteria";
import type { DocumentRepository } from "@sincpro/mobile/documents";
import { Entity } from "@sincpro/mobile/domain/entity";
import { metaOf } from "@sincpro/mobile/domain/reads";
import {
  AggregateNotFound,
  DomainValidationError,
  StaleAggregate,
} from "@sincpro/mobile/exceptions";
import {
  type RecordAction,
  recordAction,
  recordsFromService,
  recordView,
} from "@sincpro/mobile/records";

export type Due = { id: string; label: string; cents: number };
export class Payment extends Entity {
  memberId?: string;
  approved = false;
  dues: Due[] = [];
  total() {
    return this.dues.reduce((sum, d) => sum + d.cents, 0);
  }
  ensureOpen() {
    if (this.approved) throw new DomainValidationError("El pago ya fue aprobado.");
  }
  remove(id: string) {
    this.ensureOpen();
    if (!this.dues.some((d) => d.id === id))
      throw new StaleAggregate("La cuota ya no pertenece al pago.");
    this.dues = this.dues.filter((d) => d.id !== id);
  }
  approve() {
    this.ensureOpen();
    if (this.total() <= 0) throw new DomainValidationError("Agregá al menos una cuota.");
    this.approved = true;
  }
}
export class Member extends Entity {
  accountId?: string;
}
export class Account extends Entity {
  active = true;
}
type Version = { id: string; version: number };
type Name = { name: string };
export interface Store<T extends Entity> {
  get(id: string): Promise<T | null>;
  save(row: T): Promise<unknown>;
  page(query: Criteria<T>): Promise<Page<T>>;
}
export function documentStore<T extends Entity>(
  type: typeof Entity,
  repository: Pick<DocumentRepository<T>, "get" | "save" | "search">,
): Store<T> {
  return {
    get: (id) => repository.get(id),
    save: (row) => repository.save(row),
    async page(query) {
      const page = await repository.search(query);
      return {
        rows: page.toArray(),
        count: page.total,
        cursor: page.cursor,
        meta: metaOf(type),
        dropped: [],
      };
    },
  };
}

async function load<T extends Entity>(
  store: Store<T>,
  { id, version }: { id: string; version?: number },
) {
  const row = await store.get(id);
  if (!row) throw new AggregateNotFound("Registro no disponible.");
  if (version !== undefined && row.version !== version)
    throw new StaleAggregate("El registro cambió.");
  return row;
}
interface Stores {
  payments: Store<Payment>;
  members: Store<Member>;
  accounts?: Store<Account>;
}

interface ApprovalClient {
  approvePayment(
    input: Version,
    options: { idempotencyKey: string; signal?: AbortSignal },
  ): Promise<void>;
}

function named<T extends Entity>(store: Store<T> | undefined, entity: string, title: string) {
  function repository() {
    if (!store) throw new AggregateNotFound("Registro no disponible.");
    return store;
  }
  const records = recordsFromService<T, string, Name>(entity, {
    key: (row) => row.uuid,
    draft: (row) => ({ name: row.name ?? "" }),
    validate: (d) =>
      d.name.trim() ? [] : [{ id: "name", label: "Nombre", message: "Escribí un nombre." }],
    read: (id) => load(repository(), { id }),
    search: (query) => repository().page(query),
    async write(original, draft) {
      const row = await load(repository(), { id: original.uuid, version: original.version });
      if (row instanceof Payment) row.ensureOpen();
      if (!draft.name.trim()) throw new DomainValidationError("Escribí un nombre.");
      row.name = draft.name.trim();
      await repository().save(row);
      return row;
    },
  });
  return recordView(entity, records, { title });
}

class CommandApprovePayment extends Command<void> {
  constructor(readonly input: Version) {
    super();
  }
}
class CommandRemoveDue extends Command<void> {
  constructor(readonly input: Version & { dueId: string }) {
    super();
  }
}

function paymentActions(payments: Store<Payment>, client?: ApprovalClient) {
  type Dependencies = { payments: Store<Payment>; client: ApprovalClient | undefined };
  const { Feature } = servicesWith<Dependencies>();
  const billingBoundedContext = new BoundedContext<Dependencies>("billing").expectErrors(
    AggregateNotFound,
    DomainValidationError,
    StaleAggregate,
  );
  billingBoundedContext.addDependency("payments", payments);
  billingBoundedContext.addDependency("client", client);
  billingBoundedContext.feature(CommandApprovePayment)(
    class ApprovePayment extends Feature<CommandApprovePayment, void> {
      async execute({ input }: CommandApprovePayment) {
        if (this.client)
          return this.client.approvePayment(input, {
            idempotencyKey: `approve-${input.id}-${input.version}`,
            signal: this.signal,
          });
        const row = await load(this.payments, input);
        row.approve();
        await this.payments.save(row);
      }
    },
  );
  billingBoundedContext.feature(CommandRemoveDue)(
    class RemoveDue extends Feature<CommandRemoveDue, void> {
      async execute({ input }: CommandRemoveDue) {
        const row = await load(this.payments, input);
        row.remove(input.dueId);
        await this.payments.save(row);
      }
    },
  );
  return billingBoundedContext;
}

export const amount = (cents: number) => "Bs " + (cents / 100).toFixed(2);
export function collections(
  stores: Stores,
  {
    client,
    approvalRequiresNetwork = !!client,
  }: { client?: ApprovalClient; approvalRequiresNetwork?: boolean } = {},
) {
  const bus = paymentActions(stores.payments, client);
  const payment = named(stores.payments, "billing.Payment", "Pago");
  const removals = new Map<string, RecordAction<Payment>>();
  return {
    members: named(stores.members, "people.Member", "Socio"),
    accounts: named(stores.accounts, "access.Account", "Cuenta"),
    payments: payment,
    approve: recordAction(payment, {
      id: "approve",
      label: "Aprobar pago",
      primary: true,
      requiresNetwork: approvalRequiresNetwork,
      when: (r) => !r.approved,
      blocked: (r) => (r.total() <= 0 ? "Sin cuotas" : undefined),
      confirm: (r) => "Confirmá el cobro de " + amount(r.total()),
      bus,
      command: (r) => new CommandApprovePayment({ id: r.uuid, version: r.version }),
    }),
    remove({ id }: Due) {
      const existing = removals.get(id);
      if (existing) return existing;
      const installment = (row: Payment) => row.dues.find((due) => due.id === id);
      const action = recordAction(payment, {
        id: "remove-" + id,
        label: (row) => "Quitar " + installment(row)!.label,
        danger: true,
        when: (row) => !row.approved && installment(row) !== undefined,
        confirm: (row) =>
          "El nuevo total será " + amount(row.total() - installment(row)!.cents),
        bus,
        command: (row) =>
          new CommandRemoveDue({ id: row.uuid, version: row.version, dueId: id }),
      });
      removals.set(id, action);
      return action;
    },
  };
}

export function seed() {
  const account = Account.obj<Account>({ name: "Cuenta familiar" });
  const member = Member.obj<Member>({ name: "María Vargas", accountId: account.uuid });
  const payment = Payment.obj<Payment>({
    name: "Recibo 043",
    memberId: member.uuid,
    dues: ["Enero", "Febrero", "Marzo", "Abril"].map((label, i) => ({
      id: String(i),
      label,
      cents: 12500,
    })),
  });
  return { payment, member, account };
}
