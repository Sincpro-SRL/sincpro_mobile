import {
  apiOf,
  BoundedContext,
  type ChangeFeed,
  Command,
  Feature,
  operation,
  type OperationTransport,
} from "@sincpro/client-framework";
import type { Criteria, Page } from "@sincpro/criteria";
import type { DocumentRepository } from "@sincpro/mobile/adapters/repositories/documents";
import { Entity } from "@sincpro/mobile/domain/entity";
import { metaOf } from "@sincpro/mobile/domain/reads";
import {
  AggregateNotFound,
  DomainValidationError,
  StaleAggregate,
} from "@sincpro/mobile/exceptions";
import {
  localOperation,
  localOperations,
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
function named<T extends Entity>(type: typeof Entity, entity: string, title: string) {
  const entities = [entity],
    targets = { [entity]: "id" };
  const contract = {
    read: operation<{ id: string }, T>({
      identity: entity + ".Get",
      entities,
      targets,
      query: true,
      role: "get",
    }),
    search: operation<Criteria<T>, Page<T>>({
      identity: entity + ".Search",
      entities,
      targets: {},
      query: true,
      role: "search",
    }),
    write: operation<Version & Name, T>({
      identity: entity + ".Rename",
      entities,
      targets,
      query: false,
      role: "command",
    }),
  };
  return {
    bind(store: Store<T>) {
      return [
        localOperation(contract.read, (input) => load(store, input)),
        localOperation(contract.search, (q) => store.page(q)),
        localOperation(contract.write, async (input) => {
          const row = await load(store, input);
          if (row instanceof Payment) row.ensureOpen();
          if (!input.name.trim()) throw new DomainValidationError("Escribí un nombre.");
          row.name = input.name.trim();
          await store.save(row);
          return row;
        }),
      ];
    },
    view(transport: OperationTransport) {
      const api = apiOf(contract, transport);
      const hydrate = (row: T) => (row instanceof type ? row : type.obj<T>(row));
      const records = recordsFromService<T, string, Name>(entity, {
        key: (r) => r.uuid,
        draft: (r) => ({ name: r.name ?? "" }),
        validate: (d) =>
          d.name.trim()
            ? []
            : [{ id: "name", label: "Nombre", message: "Escribí un nombre." }],
        read: async (id, signal) => hydrate(await api.read({ id }, { signal })),
        search: async (query, signal) => {
          const page = await api.search(query, { signal });
          return { ...page, rows: page.rows.map(hydrate) };
        },
        write: async (r, d) =>
          hydrate(await api.write({ id: r.uuid, version: r.version, name: d.name })),
      });
      return recordView(entity, records, { title, announcesWrites: true });
    },
  };
}

const payments = named<Payment>(Payment, "billing.Payment", "Pago");
const members = named<Member>(Member, "people.Member", "Socio");
const accounts = named<Account>(Account, "access.Account", "Cuenta");
const command = {
  entities: ["billing.Payment"],
  targets: { "billing.Payment": "id" },
  query: false,
  role: "command",
};
export const approvePayment = operation<Version, void>({
  ...command,
  identity: "billing.ApprovePayment",
  rest: { method: "POST", path: "/payments/{id}/approve" },
});
const removeDue = operation<Version & { dueId: string }, void>({
  ...command,
  identity: "billing.RemoveDue",
});

export function localCollections(
  stores: { payments: Store<Payment>; members: Store<Member>; accounts?: Store<Account> },
  changes: ChangeFeed,
) {
  return localOperations(
    [
      ...members.bind(stores.members),
      ...payments.bind(stores.payments),
      ...(stores.accounts ? accounts.bind(stores.accounts) : []),
      localOperation(approvePayment, async (input) => {
        const row = await load(stores.payments, input);
        row.approve();
        await stores.payments.save(row);
      }),
      localOperation(removeDue, async (input) => {
        const row = await load(stores.payments, input);
        row.remove(input.dueId);
        await stores.payments.save(row);
      }),
    ],
    changes,
  );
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

function paymentActions(transport: OperationTransport) {
  const api = apiOf({ approvePayment, removeDue }, transport);
  const billingBoundedContext = new BoundedContext("billing").expectErrors(
    AggregateNotFound,
    DomainValidationError,
    StaleAggregate,
  );
  billingBoundedContext.feature(CommandApprovePayment)(
    class ApprovePayment extends Feature<CommandApprovePayment, void> {
      execute({ input }: CommandApprovePayment) {
        return api.approvePayment(input, {
          idempotencyKey: `approve-${input.id}-${input.version}`,
          signal: this.signal,
        });
      }
    },
  );
  billingBoundedContext.feature(CommandRemoveDue)(
    class RemoveDue extends Feature<CommandRemoveDue, void> {
      execute({ input }: CommandRemoveDue) {
        return api.removeDue(input, {
          idempotencyKey: `remove-${input.id}-${input.dueId}-${input.version}`,
          signal: this.signal,
        });
      }
    },
  );
  return billingBoundedContext;
}

export const amount = (cents: number) => "Bs " + (cents / 100).toFixed(2);
export function collections(
  transport: OperationTransport,
  { approvalRequiresNetwork = false } = {},
) {
  const bus = paymentActions(transport);
  const payment = payments.view(transport);
  const removals = new Map<string, RecordAction<Payment>>();
  return {
    members: members.view(transport),
    accounts: accounts.view(transport),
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
