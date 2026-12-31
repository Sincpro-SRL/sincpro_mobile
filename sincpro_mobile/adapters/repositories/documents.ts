import {
  BIND,
  type Cause,
  type DomainEvent,
  type Execution,
  newEntityId,
} from "@sincpro/client-framework";
import type { Count, CountMode, Criteria } from "@sincpro/criteria";
import { criteriaOf, type DocumentCriteria } from "@sincpro/mobile/domain/database/criteria";
import {
  aliased,
  compileCriteria,
  type CompiledCriteria,
  compilePage,
  countCeiling,
  countOf,
  type CriteriaSqlTarget,
  cursorAfter,
} from "@sincpro/mobile/domain/database/criteria_sql";
import { type SqlStatement } from "@sincpro/mobile/domain/database/sql";
import { isChangeTracked } from "@sincpro/mobile/domain/entity/change_tracking";
import { assertChecks } from "@sincpro/mobile/domain/entity/checks";
import { Entity, ERemoteState, RemoteEntity } from "@sincpro/mobile/domain/entity/entity";
import { EntityCollection } from "@sincpro/mobile/domain/entity/entity_collection";
import { reconcile } from "@sincpro/mobile/domain/entity/reconcile";
import {
  type AnyClass,
  heldEntities,
  type Relation,
  relationPersists,
  relationRemoves,
  relations,
  relationWrites,
} from "@sincpro/mobile/domain/entity/relations";
import {
  applyAcknowledgement,
  remoteCheckpoint,
  takeAcceptedWrite,
} from "@sincpro/mobile/domain/entity/remote_sync";
import type { Recorded } from "@sincpro/mobile/domain/events/recorded";
import {
  type ColumnValue,
  type DocumentRow,
  type DocumentStore,
  type Outbox,
  StoreMode,
} from "@sincpro/mobile/domain/repositories/document_store";
import {
  fireHooks,
  fireSearch,
  type Hook,
  type HookMoment,
  Hooks,
} from "@sincpro/mobile/domain/repositories/hooks";
import { DomainAppError, StaleAggregate } from "@sincpro/mobile/exceptions";
import {
  envelopeOfRecorded,
  storedMessageOf,
} from "@sincpro/mobile/infrastructure/events/stored";

import { type DocumentChanges, PendingChanges } from "./document_changes";

type EntityType<T extends Entity> = AnyClass<T>;

export interface RepositoryOptions<T extends Entity> {
  scope?: RepositoryScope;
  changes?: DocumentChanges;
  mode?: StoreMode;
  hooks?: Hooks;
  outbox?: Outbox;
  columns?: (entity: T) => Record<string, ColumnValue>;
}

interface Remembered {
  entity: Entity;
  version: number;
  updatedAt: string | null;
  createdAt: string;
  events: Recorded[];
  eventIds: string[];
  checkpoints: (() => void)[];
}

interface Session {
  importing?: boolean;
  changes: PendingChanges;
  deliver: boolean;
  outboxes: Set<Outbox>;
  saving: Set<string>;
  remembered: Map<Entity, Remembered>;
}

/** The alias a statement's rows are read under by `searchSql`. */
const QUERIED = "queried";
/** How many values one `IN (…)` binds: far under SQLite's variable limit. */
const IN_BATCH = 500;

/** Related repositories and hook guards belong to the same unit of work. */
export class RepositoryScope {
  readonly changes = new PendingChanges();
  readonly rollback: (() => void)[] = [];
  constructor(
    readonly parent?: RepositoryScope,
    readonly bindStore?: (store: DocumentStore) => DocumentStore,
    readonly bindOutbox?: (outbox: Outbox) => Outbox,
  ) {}
  undo() {
    for (const restore of this.rollback.reverse()) restore();
    this.rollback.length = 0;
  }

  readonly registry = new Map<Function, DocumentRepository<Entity>>();
  readonly hookRepos = new Set<DocumentRepository<Entity>>();
  of<T extends Entity>(type: AnyClass<T>): DocumentRepository<T> {
    if (!this.registry.has(type) && this.parent) return this.parent.of(type).within(this);
    const found = this.registry.get(type);
    if (!found) throw new DomainAppError(`no document repository for ${type.name}`);
    return found as unknown as DocumentRepository<T>;
  }
}
export const applicationRepositories = new RepositoryScope();

export class DocumentRepository<T extends Entity> {
  private readonly scope: RepositoryScope;
  private readonly inflight = new Map<string, T>();
  /** The run this view of the repository saves for (`BIND`): its events continue that flow. */
  private readonly cause: Cause | undefined = undefined;

  constructor(
    readonly type: EntityType<T>,
    private readonly store: DocumentStore,
    private readonly options: RepositoryOptions<T> = {},
  ) {
    this.scope = options.scope ?? applicationRepositories;
    const { registry } = this.scope;
    if (registry.has(type)) {
      throw new DomainAppError(`document repository already registered for ${type.name}`);
    }
    registry.set(type, this as unknown as DocumentRepository<Entity>);
  }

  within(scope: RepositoryScope): this {
    if (scope.parent !== this.scope || !scope.bindStore)
      throw new DomainAppError("Repository belongs to another unit of work");
    const existing = scope.registry.get(this.type);
    if (existing) return existing as unknown as this;
    const store = scope.bindStore(this.store);
    const outbox = this.options.outbox;
    const view = Object.assign(Object.create(this) as this, {
      store,
      scope,
      inflight: new Map(),
      options: {
        ...this.options,
        scope,
        outbox: outbox ? scope.bindOutbox!(outbox) : undefined,
      },
    });
    scope.registry.set(this.type, view as unknown as DocumentRepository<Entity>);
    return view;
  }

  static reset(): void {
    applicationRepositories.registry.clear();
    applicationRepositories.hookRepos.clear();
  }

  /** The document repository registered for `type`: the one `sqliteDocuments(type, …)` made. */
  static of<T extends Entity>(type: AnyClass<T>): DocumentRepository<T> {
    return applicationRepositories.of(type);
  }

  async save(
    entity: T | T[] | EntityCollection<T>,
    options?: { deliver?: boolean },
  ): Promise<void> {
    await this.commit(options, async (session) => {
      for (const item of toItems(entity)) await this.persistIn(item, "save", session);
    });
  }

  async upsert(entity: T | T[] | EntityCollection<T>): Promise<void> {
    await this.commit(undefined, async (session) => {
      for (const item of toItems(entity)) await this.persistIn(item, "upsert", session);
    });
  }

  async remove(entity: T | T[]): Promise<void> {
    const items = Array.isArray(entity) ? entity : [entity];
    await this.commit({ deliver: false }, async (session) => {
      for (const item of items) await this.deleteIn(item, session);
    });
  }

  async removeById(uuid: string): Promise<void> {
    await this.commit({ deliver: false }, async (session) => {
      await this.deleteById(session, uuid);
    });
  }

  /**
   * This repository as `execution` uses it — what it is as a dependency of a bounded context: the
   * events it stores continue that run's flow (its `correlationId`, caused by it). The same
   * store, outbox and in-flight aggregates.
   */
  [BIND](execution: Execution): this {
    const cause: Cause = { id: execution.id, correlationId: execution.correlationId };
    return Object.assign(Object.create(this) as this, { cause });
  }

  /** Stores `events` — one flow — and asks for their delivery. */
  async publish(events: readonly DomainEvent[]): Promise<void> {
    this.assertCanWrite();
    const outbox = this.outbox();
    const flow = newEntityId();
    await this.store.transaction(async () => {
      for (const [index, event] of events.entries()) {
        const recorded: Recorded = {
          id: index === 0 ? flow : newEntityId(),
          event,
          sequence: index + 1,
          correlationId: flow,
        };
        await outbox.save(
          storedMessageOf("event", event, envelopeOfRecorded(recorded, this.cause)),
        );
      }
    });
    outbox.schedule();
  }

  kick(): void {
    this.options.outbox?.schedule();
  }

  /** The document of `uuid`, as every read hydrates it, or `null`. */
  async get(uuid: string): Promise<T | null> {
    return this.loadById(uuid);
  }

  /** The documents of `uuids`, in the order asked, one query per 500: the missing are not there. */
  async browse(uuids: readonly string[]): Promise<EntityCollection<T>> {
    const found = await this.findIn("uuid", uuids);
    await this.afterSearch(found);
    return new EntityCollection(found);
  }

  /**
   * Every document the criteria matches, in its order — a read whose size nobody bounded, said
   * by name. A screen reads a page (`search`); this is for a use case that needs them all.
   */
  async fetchAll(criteria: DocumentCriteria<T> = {}): Promise<EntityCollection<T>> {
    const found = await this.hydrateAll(
      await this.store.selectMatching(compileCriteria(criteria, this.sqlTarget())),
    );
    await this.afterSearch(found);
    return new EntityCollection(found);
  }

  /** The first document the criteria matches, in its order or the entity's, or `null`. */
  async first(criteria: DocumentCriteria<T> = {}): Promise<T | null> {
    return (await this.search(this.single(criteria))).first() ?? null;
  }

  /** Whether any document matches the criteria. */
  async exists(criteria: DocumentCriteria<T> = {}): Promise<boolean> {
    return (await this.search(this.single(criteria))).isNotEmpty;
  }

  findByIdSync(uuid: string): T | null {
    return this.loadByIdSync(uuid);
  }

  findByIdsSync(uuids: string[]): EntityCollection<T> {
    const found: T[] = [];
    for (const uuid of uuids) {
      const one = this.loadByIdSync(uuid);
      if (one) found.push(one);
    }
    return new EntityCollection(found);
  }

  /**
   * One page of what the criteria matches — what a screen reads, as the backend's
   * `repository.search`: never the whole table.
   *
   * 1. The page is compiled in SQL (`compilePage`): the criteria's order, else the entity's
   *    `DEFAULT_ORDER`, closed by `uuid`; fifty rows unless it says; past its cursor.
   * 2. One row more than the page is read, to know whether another follows.
   * 3. The page's rows are hydrated as every read hydrates them, and `after_search` hears them.
   * Final: the collection, with the cursor of the next page (`null` when it is the last, or the
   * page skipped rows instead of resuming) and the count its `count` asks: none, up to
   * `COUNT_CEILING` (the default), or exact.
   */
  async search(criteria: DocumentCriteria<T> = {}): Promise<EntityCollection<T>> {
    return this.paged(criteria, this.sqlTarget());
  }

  /**
   * A page of the documents a SQL statement answers — a join, a subquery, what a criteria over
   * this entity cannot say —, read as `search` reads: the criteria filters, orders and pages over
   * it, the next page by its cursor or by rows, and counted. The statement selects this table's
   * rows (`uuid`, `version`, `data` and its columns); its values are bound (`sql`).
   *
   *     tickets.searchSql(
   *       sql`SELECT t.* FROM tickets t
   *           JOIN customers c ON c.uuid = json_extract(t.data, '$.customerId')
   *           WHERE c.vat = ${vat}`,
   *       criteria<Ticket>().selection(["state", "=", "open"]).limit(20),
   *     );
   */
  async searchSql(
    statement: SqlStatement,
    criteria: DocumentCriteria<T> = {},
  ): Promise<EntityCollection<T>> {
    return this.paged(
      criteria,
      { ...this.sqlTarget(), table: QUERIED },
      aliased(statement, QUERIED),
    );
  }

  /** How many the criteria's filter matches, its order and page aside. */
  async count(criteria: DocumentCriteria<T> = {}): Promise<Count> {
    const asked = criteriaOf(criteria);
    const filter = compileCriteria({ selection: asked.selection }, this.sqlTarget());
    return (await this.counted(filter, asked.count === "exact" ? "exact" : "capped"))!;
  }

  async findByRemoteId(remoteId: number): Promise<T | null> {
    const found = await this.findIn("remoteId", [remoteId]);
    return found[0] ?? null;
  }

  findByRemoteIdSync(remoteId: number): T | null {
    const select = this.store.selectBySync;
    if (!select || !this.store.hasColumn("remoteId")) {
      throw new DomainAppError("this document store cannot query remoteId synchronously");
    }
    const row = select.call(this.store, "remoteId", remoteId)[0];
    return row ? this.hydrateSync(row) : null;
  }

  async findByRemoteIds(remoteIds: number[]): Promise<EntityCollection<T>> {
    const found = await this.findIn("remoteId", remoteIds);
    await this.afterSearch(found);
    return new EntityCollection(found);
  }

  async findByRemoteState(
    state: ERemoteState | ERemoteState[],
  ): Promise<EntityCollection<T>> {
    const found = await this.findIn("remoteState", Array.isArray(state) ? state : [state]);
    await this.afterSearch(found);
    return new EntityCollection(found);
  }

  async findDirty(): Promise<EntityCollection<T>> {
    if (!this.store.hasColumn("ackedVersion")) {
      const found = (await this.readAll()).filter(
        (entity) => entity instanceof RemoteEntity && entity.isDirty,
      );
      await this.afterSearch(found);
      return new EntityCollection(found);
    }
    return this.fetchAll({
      selection: {
        field: "version",
        operator: "!=",
        value: { $: "field", name: "ackedVersion" },
      },
    } as DocumentCriteria<T>);
  }

  async acknowledge(entity: T, remoteId?: number): Promise<void> {
    if (!(entity instanceof RemoteEntity)) {
      throw new DomainAppError("only a remote document can be acknowledged");
    }
    if (entity.version === 0) {
      throw new DomainAppError("acknowledge a document after it has been saved");
    }
    const existing = await this.store.read(entity.uuid);
    if (!existing || storedVersion(existing) !== entity.version) {
      throw new StaleAggregate(
        `${entity.constructor.name} ${entity.uuid} is at version ${existing ? storedVersion(existing) : "none"}, not ${entity.version}`,
      );
    }
    const restoreRemote = remoteCheckpoint(entity);
    const restoreSnapshot = isChangeTracked(entity) ? entity.changeCheckpoint() : undefined;
    const restore = () => {
      restoreRemote();
      restoreSnapshot?.();
    };
    try {
      applyAcknowledgement(entity, remoteId);
      const row: DocumentRow = {
        uuid: entity.uuid,
        version: entity.version,
        data: documentData(entity),
        columns: this.columnValues(entity),
      };
      const written = await this.store.update(row, entity.version);
      if (!written) {
        throw new StaleAggregate(
          `${entity.constructor.name} ${entity.uuid} changed while it was acknowledged`,
        );
      }
      if (isChangeTracked(entity)) entity.takeSnapshot();
      if (this.scope.parent) this.scope.rollback.push(restore);
    } catch (error) {
      restore();
      throw error;
    }
    const changes = this.scope.parent ? this.scope.changes : new PendingChanges();
    changes.add(this.options.changes, entity.uuid);
    if (!this.scope.parent) changes.publish();
  }

  async pull(local: T | null, incoming: T): Promise<T> {
    if (!(incoming instanceof RemoteEntity) || (local && !(local instanceof RemoteEntity))) {
      throw new DomainAppError("only a remote document can be pulled");
    }
    if (local?.isDirty) return local;
    const target = local ?? incoming;
    await this.commit({ deliver: false }, async (session) => {
      session.importing = true;
      remember(session, target);
      const decision = reconcile(local, incoming);
      if (decision.write !== "keep")
        await this.persistIn(decision.entity as T, "save", session);
    });
    return target;
  }

  private async commit(
    options: { deliver?: boolean } | undefined,
    work: (session: Session) => Promise<void>,
  ): Promise<void> {
    this.assertCanWrite();
    let session: Session | null = null;
    try {
      await this.store.transaction(async () => {
        session = this.openSession(options);
        await work(session);
      });
    } catch (error) {
      if (session) restoreSession(session);
      throw error;
    }
    if (this.scope.parent && session) {
      const committed = session;
      this.scope.rollback.push(() => restoreSession(committed));
    }
    this.schedule(session);
  }

  private assertCanWrite(): void {
    const self = this as unknown as DocumentRepository<Entity>;
    const { hookRepos } = this.scope;
    if (hookRepos.has(self) || (hookRepos.size > 0 && this.store.inTransaction())) {
      throw new DomainAppError("a hook cannot write through the same repository");
    }
  }

  private async persistIn(
    entity: T,
    kind: "save" | "upsert",
    session: Session,
  ): Promise<void> {
    if (session.saving.has(entity.uuid)) return;
    session.saving.add(entity.uuid);
    remember(session, entity);
    const hooks = this.hooksOf(entity);
    const creating = entity.isNew;
    if (kind === "save") {
      await this.runHooks(hooks, "before_save", entity);
      await this.runHooks(hooks, creating ? "before_create" : "before_update", entity);
      assertChecks(entity);
      await this.cascade(entity, kind, session);
      if (!session.importing && isChangeTracked(entity)) entity.recordChanges();
    } else {
      await this.runHooks(hooks, "before_save", entity);
      await this.cascade(entity, kind, session);
    }
    await this.writeRow(entity, kind === "upsert");
    session.changes.add(this.options.changes, entity.uuid);
    if (session.importing && entity.recordedEvents().length)
      throw new DomainAppError("A pulled document cannot enqueue local events");
    await this.flush(entity, session);
    entity.noteHeld();
    if (isChangeTracked(entity)) entity.takeSnapshot();
    if (kind === "save") {
      await this.runHooks(hooks, creating ? "after_create" : "after_update", entity);
    }
    await this.runHooks(hooks, "after_save", entity);
  }

  private async cascade(entity: T, kind: "save" | "upsert", session: Session): Promise<void> {
    for (const relation of relations(entity)) {
      const current = heldEntities(fieldOf(entity, relation.field));
      const writes = relationWrites(relation);
      const removes = relationRemoves(relation);
      if (!writes && !removes) continue;
      const repo = this.repositoryFor(relation.type);
      if (removes) {
        const seen = new Set(current.map((child) => child.uuid));
        for (const previous of entity.heldIds(relation.field)) {
          if (!seen.has(previous)) await repo.deleteById(session, previous);
        }
      }
      if (!writes) continue;
      for (const child of current) {
        if (relationPersists(relation, (child as Entity).isNew)) {
          await repo.persistIn(child as Entity, kind, session);
        }
      }
    }
  }

  private async deleteIn(entity: T, session: Session): Promise<void> {
    if (session.saving.has(entity.uuid)) return;
    session.saving.add(entity.uuid);
    remember(session, entity);
    const hooks = this.hooksOf(entity);
    await this.runHooks(hooks, "before_remove", entity);
    for (const relation of relations(entity)) {
      if (!relationRemoves(relation)) continue;
      const repo = this.repositoryFor(relation.type);
      for (const child of heldEntities(fieldOf(entity, relation.field))) {
        await repo.deleteIn(child as Entity, session);
      }
    }
    await this.store.remove(entity.uuid);
    session.changes.add(this.options.changes, entity.uuid);
    await this.runHooks(hooks, "after_remove", entity);
  }

  private async deleteById(session: Session, uuid: string): Promise<void> {
    const found = await this.loadById(uuid);
    if (found) await this.deleteIn(found, session);
  }

  private async writeRow(entity: T, upsert: boolean): Promise<void> {
    const existing = await this.store.read(entity.uuid);
    const previous = existing ? storedVersion(existing) : null;
    const expected = previous === null ? 0 : previous;
    if (!upsert && expected !== entity.version) {
      throw new StaleAggregate(
        `${entity.constructor.name} ${entity.uuid} is at version ${previous ?? "none"}, not ${entity.version}`,
      );
    }
    entity.version = (previous ?? 0) + 1;
    if (entity instanceof RemoteEntity) {
      if (takeAcceptedWrite(entity)) entity.ackedVersion = entity.version;
      entity.remoteState = entity.isDirty ? ERemoteState.PENDING : ERemoteState.SYNCED;
    }
    entity.updatedAt = new Date().toISOString();
    if (!entity.createdAt) entity.createdAt = entity.updatedAt;
    const row: DocumentRow = {
      uuid: entity.uuid,
      version: entity.version,
      data: documentData(entity),
      columns: this.columnValues(entity),
    };
    if (upsert) {
      await this.store.upsert(row);
      return;
    }
    if (previous === null) {
      try {
        await this.store.insert(row);
      } catch (error) {
        const raced = await this.store.read(entity.uuid);
        if (raced) {
          throw new StaleAggregate(
            `${entity.constructor.name} ${entity.uuid} is at version ${storedVersion(raced)}, not 0`,
          );
        }
        throw error;
      }
      return;
    }
    const written = await this.store.update(row, expected);
    if (!written) {
      const raced = await this.store.read(entity.uuid);
      const current = raced ? storedVersion(raced) : "none";
      throw new StaleAggregate(
        `${entity.constructor.name} ${entity.uuid} is at version ${current}, not ${expected}`,
      );
    }
  }

  private columnValues(entity: T): Record<string, ColumnValue> {
    const columns = { ...(this.options.columns?.(entity) ?? {}) };
    if (!(entity instanceof RemoteEntity)) return columns;
    if (this.store.hasColumn("remoteId") && columns.remoteId === undefined) {
      columns.remoteId = entity.remoteId ?? null;
    }
    if (this.store.hasColumn("remoteState") && columns.remoteState === undefined) {
      columns.remoteState = entity.remoteState;
    }
    if (this.store.hasColumn("ackedVersion") && columns.ackedVersion === undefined) {
      columns.ackedVersion = entity.ackedVersion;
    }
    return columns;
  }

  private async flush(entity: T, session: Session): Promise<void> {
    const recorded = entity.releaseRecorded();
    if (recorded.length === 0) return;
    const outbox = this.options.outbox;
    if (!outbox) {
      if ((this.options.mode ?? StoreMode.LOCAL) === StoreMode.RELAY) {
        throw new DomainAppError("a relay repository needs an outbox");
      }
      entity.restoreRecorded(recorded);
      return;
    }
    for (const item of recorded) {
      await outbox.save(
        storedMessageOf("event", item.event, envelopeOfRecorded(item, this.cause)),
      );
    }
    if (session.deliver) session.outboxes.add(outbox);
  }

  private async loadById(uuid: string): Promise<T | null> {
    const pending = this.inflight.get(uuid);
    if (pending) return pending;
    const row = await this.store.read(uuid);
    return row ? this.hydrate(row) : null;
  }

  private loadByIdSync(uuid: string): T | null {
    const pending = this.inflight.get(uuid);
    if (pending) return pending;
    const readSync = this.store.readSync;
    if (!readSync) {
      throw new DomainAppError("this document store cannot read synchronously");
    }
    const row = readSync.call(this.store, uuid);
    return row ? this.hydrateSync(row) : null;
  }

  private async hydrate(row: DocumentRow): Promise<T> {
    const pending = this.inflight.get(row.uuid);
    if (pending) return pending;
    const entity = this.materialize(row);
    this.inflight.set(entity.uuid, entity);
    try {
      await this.attachRelations(entity);
      entity.noteHeld();
      await this.runHooks(this.hooksOf(entity), "after_read", entity);
      if (isChangeTracked(entity)) entity.takeSnapshot();
      return entity;
    } finally {
      this.inflight.delete(entity.uuid);
    }
  }

  private hydrateSync(row: DocumentRow): T {
    const pending = this.inflight.get(row.uuid);
    if (pending) return pending;
    const entity = this.materialize(row);
    this.inflight.set(entity.uuid, entity);
    try {
      this.attachRelationsSync(entity);
      entity.noteHeld();
      if (isChangeTracked(entity)) entity.takeSnapshot();
      return entity;
    } finally {
      this.inflight.delete(entity.uuid);
    }
  }

  private materialize(row: DocumentRow): T {
    const parsed = JSON.parse(row.data) as { version?: unknown };
    const entity = (this.type as unknown as { fromJSON(json: unknown): T }).fromJSON(parsed);
    if (typeof row.version === "number" && !Number.isNaN(row.version)) {
      entity.version = row.version;
    } else if (typeof parsed.version !== "number") {
      entity.version = 1;
    }
    if (entity instanceof RemoteEntity) {
      const storedAck = row.columns.ackedVersion;
      if (typeof storedAck === "number" && !Number.isNaN(storedAck)) {
        entity.ackedVersion = storedAck;
      } else if (
        entity.ackedVersion === 0 &&
        entity.remoteState === ERemoteState.SYNCED &&
        entity.version > 0
      ) {
        entity.ackedVersion = entity.version;
      }
    }
    return entity;
  }

  private async attachRelations(entity: T): Promise<void> {
    const record = entity as unknown as Record<string, unknown>;
    for (const relation of relations(entity)) {
      record[relation.field] = await this.resolveRelation(relation, record[relation.field]);
    }
  }

  private attachRelationsSync(entity: T): void {
    const record = entity as unknown as Record<string, unknown>;
    for (const relation of relations(entity)) {
      record[relation.field] = this.resolveRelationSync(relation, record[relation.field]);
    }
  }

  private async resolveRelation(relation: Relation, value: unknown): Promise<unknown> {
    if (Array.isArray(value)) {
      const resolved = [];
      for (const item of value) {
        const one = await this.resolveOne(relation, item);
        if (one != null) resolved.push(one);
      }
      return resolved;
    }
    return this.resolveOne(relation, value);
  }

  private resolveRelationSync(relation: Relation, value: unknown): unknown {
    if (Array.isArray(value)) {
      const resolved = [];
      for (const item of value) {
        const one = this.resolveOneSync(relation, item);
        if (one != null) resolved.push(one);
      }
      return resolved;
    }
    return this.resolveOneSync(relation, value);
  }

  private async resolveOne(relation: Relation, value: unknown): Promise<unknown> {
    if (typeof value === "string") {
      return this.repositoryFor(relation.type).loadById(value);
    }
    if (value && typeof value === "object") return entityFromJSON(relation, value);
    return value ?? null;
  }

  private resolveOneSync(relation: Relation, value: unknown): unknown {
    if (typeof value === "string") {
      return this.repositoryFor(relation.type).loadByIdSync(value);
    }
    if (value && typeof value === "object") return entityFromJSON(relation, value);
    return value ?? null;
  }

  /**
   * The documents whose `field` holds one of `values`, grouped in the order the values were
   * asked: one query per `IN_BATCH` values, on the column when the store has it, else on the
   * document's JSON.
   */
  private async findIn(field: string, values: readonly ColumnValue[]): Promise<T[]> {
    const asked = [...new Set(values)];
    const byValue = new Map<ColumnValue, T[]>();
    for (let start = 0; start < asked.length; start += IN_BATCH) {
      const batch = asked.slice(start, start + IN_BATCH);
      const rows = await this.store.selectMatching(
        compileCriteria(
          { selection: { field, operator: "in", value: batch } } as DocumentCriteria<T>,
          this.sqlTarget(),
        ),
      );
      for (const entity of await this.hydrateAll(rows)) {
        const value = (entity as unknown as Record<string, ColumnValue>)[field];
        byValue.set(value, [...(byValue.get(value) ?? []), entity]);
      }
    }
    return values.flatMap((value) => byValue.get(value) ?? []);
  }

  /**
   * One page, as `search` and `searchSql` read it:
   * 1. Compiled in SQL (`compilePage`): the criteria's order, else the entity's
   *    `DEFAULT_ORDER`, closed by `uuid`; fifty rows unless it says; past its cursor.
   * 2. One row more than the page is read, to know whether another follows.
   * 3. The page's rows are hydrated as every read hydrates them, and `after_search` hears them.
   * Final: the collection, with the cursor of the next page (`null` when it is the last, or the
   * page skipped rows instead of resuming) and the count its `count` asks.
   */
  private async paged(
    criteria: DocumentCriteria<T>,
    target: CriteriaSqlTarget,
    from?: SqlStatement,
  ): Promise<EntityCollection<T>> {
    const page = compilePage(criteria, target, { order: this.entity().DEFAULT_ORDER() });
    const rows = await this.store.selectMatching(page.rows, from);
    const shown = rows.slice(0, page.limit);
    const found = await this.hydrateAll(shown);
    await this.afterSearch(found);
    const collection = new EntityCollection(found);
    const last = shown.at(-1);
    collection.cursor =
      rows.length > page.limit && page.resumable && last
        ? cursorAfter(
            { ...last.columns, uuid: last.uuid, version: last.version, data: last.data },
            page,
          )
        : null;
    collection.total = await this.counted(page.filter, page.count, from);
    return collection;
  }

  /** The criteria as a page of one, uncounted: what `first` and `exists` ask. */
  private single(criteria: DocumentCriteria<T>): Criteria<T> {
    return { ...criteriaOf(criteria), pagination: { limit: 1 }, count: "none" };
  }

  private async counted(
    filter: CompiledCriteria,
    mode: CountMode,
    from?: SqlStatement,
  ): Promise<Count | null> {
    if (mode === "none") return null;
    return countOf(await this.store.countMatching(filter, countCeiling(mode), from), mode);
  }

  private async hydrateAll(rows: readonly DocumentRow[]): Promise<T[]> {
    const found: T[] = [];
    for (const row of rows) found.push(await this.hydrate(row));
    return found;
  }

  private async readAll(): Promise<T[]> {
    return this.hydrateAll(await this.store.list());
  }

  private entity(): typeof Entity {
    return this.type as unknown as typeof Entity;
  }

  private async afterSearch(records: readonly T[]): Promise<void> {
    await fireSearch(this.options.hooks?.ofType(this.type) ?? [], records);
  }

  private async runHooks(
    hooks: Hook[],
    moment: Exclude<HookMoment, "after_search">,
    entity: T,
  ): Promise<void> {
    if (hooks.length === 0) return;
    const self = this as unknown as DocumentRepository<Entity>;
    const { hookRepos } = this.scope;
    hookRepos.add(self);
    try {
      await fireHooks(hooks, moment, entity);
    } finally {
      hookRepos.delete(self);
    }
  }

  private hooksOf(entity: T): Hook[] {
    return this.options.hooks?.of(entity) ?? [];
  }

  private sqlTarget(): CriteriaSqlTarget {
    return {
      table: this.store.table,
      column: (field) =>
        field === "uuid" || field === "version" || this.store.hasColumn(field),
      relation: (name) => {
        const declared = relations(Object.create(this.type.prototype)).find(
          (item) => item.field === name,
        );
        if (!declared) return undefined;
        return this.repositoryFor(declared.type).sqlTarget();
      },
    };
  }

  private repositoryFor(type: Function): DocumentRepository<Entity> {
    return this.scope.of(type as AnyClass<Entity>);
  }

  private openSession(options?: { deliver?: boolean }): Session {
    const mode = this.options.mode ?? StoreMode.LOCAL;
    return {
      changes: this.scope.parent ? this.scope.changes : new PendingChanges(),
      deliver: options?.deliver ?? mode === StoreMode.RELAY,
      outboxes: new Set(),
      saving: new Set(),
      remembered: new Map(),
    };
  }

  private schedule(session: Session | null): void {
    if (!this.scope.parent) session?.changes.publish();
    if (!session?.deliver) return;
    for (const outbox of session.outboxes) outbox.schedule();
  }

  private outbox(): Outbox {
    if (!this.options.outbox) throw new DomainAppError("publish needs an outbox");
    return this.options.outbox;
  }
}

function remember(session: Session, entity: Entity): void {
  if (session.remembered.has(entity)) return;
  session.remembered.set(entity, {
    checkpoints: [
      entity.heldCheckpoint(),
      ...(isChangeTracked(entity) ? [entity.changeCheckpoint()] : []),
      ...(entity instanceof RemoteEntity ? [remoteCheckpoint(entity)] : []),
    ],
    entity,
    version: entity.version,
    updatedAt: entity.updatedAt,
    createdAt: entity.createdAt,
    events: [...entity.recordedEvents()],
    eventIds: [...entity.eventIds],
  });
}

function restoreSession(active: Session): void {
  for (const remembered of active.remembered.values()) {
    for (const restore of remembered.checkpoints) restore();
    remembered.entity.version = remembered.version;
    remembered.entity.updatedAt = remembered.updatedAt;
    remembered.entity.createdAt = remembered.createdAt;
    remembered.entity.eventIds = [...remembered.eventIds];
    remembered.entity.replaceRecorded(remembered.events);
  }
}

function storedVersion(row: DocumentRow): number {
  if (typeof row.version === "number" && !Number.isNaN(row.version)) return row.version;
  const parsed = JSON.parse(row.data) as { version?: unknown };
  return typeof parsed.version === "number" ? parsed.version : 1;
}

function documentData(entity: Entity): string {
  const parsed = JSON.parse(entity.asJSON()) as Record<string, unknown>;
  const record = entity as unknown as Record<string, unknown>;
  for (const relation of relations(entity)) {
    const value = record[relation.field];
    if (Array.isArray(value)) {
      parsed[relation.field] = heldEntities(value).map((child) => child.uuid);
      continue;
    }
    const held = heldEntities(value);
    if (held.length === 1) parsed[relation.field] = held[0].uuid;
  }
  return JSON.stringify(parsed);
}

function fieldOf(entity: Entity, field: string): unknown {
  return (entity as unknown as Record<string, unknown>)[field];
}

function entityFromJSON(relation: Relation, value: unknown): Entity {
  const type = relation.type as unknown as { fromJSON(json: unknown): Entity };
  return type.fromJSON(value);
}

function toItems<T extends Entity>(entity: T | T[] | EntityCollection<T>): T[] {
  if (Array.isArray(entity)) return entity;
  if (entity instanceof EntityCollection) return entity.toArray();
  return [entity];
}

function extendsRemote(type: Function): boolean {
  return type === RemoteEntity || type.prototype instanceof RemoteEntity;
}

/** A repository of one entity with its own questions: a class extending `DocumentRepository`. */
export type RepositoryClass<T extends Entity, R extends DocumentRepository<T>> = new (
  type: EntityType<T>,
  store: DocumentStore,
  options: RepositoryOptions<T>,
) => R;

export interface DocumentSpec<T extends Entity, R extends DocumentRepository<T>> {
  changes?: DocumentChanges;
  mode?: StoreMode;
  hooks?: Hooks;
  outbox?: Outbox;
  columns?: Record<string, (entity: T) => ColumnValue>;
  repository?: RepositoryClass<T, R>;
}

export function documents<T extends Entity, R extends DocumentRepository<T>>(
  type: EntityType<T>,
  spec: DocumentSpec<T, R>,
  store: (names: string[], integers: string[]) => DocumentStore,
  scope = applicationRepositories,
): R {
  const columns = { ...(spec.columns ?? {}) };
  if (extendsRemote(type)) {
    columns.remoteId ??= (entity) => (entity as unknown as RemoteEntity).remoteId ?? null;
    columns.remoteState ??= (entity) =>
      (entity as unknown as RemoteEntity).remoteState ?? null;
    columns.ackedVersion ??= (entity) =>
      (entity as unknown as RemoteEntity).ackedVersion ?? 0;
  }
  const names = Object.keys(columns);
  const integers = names.filter((name) => name === "remoteId" || name === "ackedVersion");
  const readColumns = (entity: T) => {
    const row: Record<string, ColumnValue> = {};
    for (const name of names) row[name] = columns[name](entity);
    return row;
  };
  const mode = spec.mode ?? StoreMode.LOCAL;
  const Repository = (spec.repository ?? DocumentRepository) as RepositoryClass<T, R>;
  return new Repository(type, store(names, integers), {
    scope,
    mode,
    changes: spec.changes,
    hooks: spec.hooks,
    outbox: spec.outbox,
    columns: names.length > 0 ? readColumns : undefined,
  });
}
