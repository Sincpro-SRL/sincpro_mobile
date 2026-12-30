import { newEntityId } from "@sincpro/client-framework";
import { type IMigration, sql } from "@sincpro/mobile/domain/database";
import { DomainAppError } from "@sincpro/mobile/exceptions";
import { DBCursor, sqliteTransaction } from "@sincpro/mobile/infrastructure/database";

export const scheduledJobsMigration: IMigration = {
  name: "scheduled_jobs",
  async migrationFn() {
    await DBCursor.execAsync(`CREATE TABLE IF NOT EXISTS scheduled_jobs(
   scope TEXT NOT NULL, task TEXT NOT NULL, occurrence TEXT NOT NULL,
   attempt TEXT NOT NULL, started INTEGER NOT NULL, expires INTEGER NOT NULL,
   state TEXT NOT NULL CHECK(state IN ('running','failed','succeeded')),
   finished INTEGER, PRIMARY KEY(scope,task))`);
  },
};

export interface JobScope {
  company: string;
  device: string;
  user: string;
}
export interface ScheduledAttempt {
  readonly occurrence: string;
  readonly attempt: string;
  readonly scope: Readonly<JobScope>;
  /** Check before each bounded batch, including after network waits. */
  current(): Promise<boolean>;
}
interface Schedule {
  task: string;
  intervalMs: number;
  leaseMs: number;
  scope(): JobScope | undefined;
  now?(): number;
}
interface JobRow {
  occurrence: string;
  attempt: string;
  expires: number;
  started: number;
  finished: number | null;
  state: "running" | "failed" | "succeeded";
}

function key(scope: JobScope) {
  const fields = [scope.company, scope.device, scope.user];
  if (fields.some((field) => !field.trim())) throw new DomainAppError("Incomplete job scope");
  return JSON.stringify(fields);
}

export function jobStatus(scope: JobScope, task: string) {
  return DBCursor.getFirstAsync<JobRow>(
    "SELECT occurrence,attempt,expires,started,finished,state FROM scheduled_jobs WHERE scope=? AND task=?",
    key(scope),
    task,
  );
}

/** One catch-up run for missed intervals. Retry an unfinished occurrence with its original effect key. */
export function scheduledJob(
  schedule: Schedule,
  dispatch: (attempt: ScheduledAttempt) => Promise<void>,
) {
  const { task, intervalMs, leaseMs, now = Date.now } = schedule;
  if (!task.trim() || ![intervalMs, leaseMs].every((n) => Number.isSafeInteger(n) && n > 0))
    throw new DomainAppError("Invalid job schedule");
  return async () => {
    const identity = schedule.scope();
    if (!identity) return;
    const scope = Object.freeze({ ...identity });
    const owner = key(scope);
    const authorized = () => {
      const active = schedule.scope();
      return active !== undefined && key(active) === owner;
    };
    const claim = await sqliteTransaction((tx) => {
      if (!authorized()) return;
      const previous = tx.first<JobRow>(
        sql`SELECT * FROM scheduled_jobs WHERE scope=${owner} AND task=${task}`,
      );
      const started = now();
      if (previous?.state === "running" && previous.expires > started) return;
      if (
        previous?.state === "succeeded" &&
        previous.finished !== null &&
        previous.finished + intervalMs > started
      )
        return;
      const occurrence =
        previous && previous.state !== "succeeded" ? previous.occurrence : newEntityId();
      const attempt = newEntityId();
      tx.run(sql`INSERT INTO scheduled_jobs(scope,task,occurrence,attempt,started,expires,state)
 VALUES (${owner},${task},${occurrence},${attempt},${started},${started + leaseMs},'running')
 ON CONFLICT(scope,task) DO UPDATE SET occurrence=excluded.occurrence,attempt=excluded.attempt,started=excluded.started,expires=excluded.expires,state='running',finished=NULL`);
      return { attempt, occurrence };
    });
    if (!claim) return;
    async function current() {
      const row = await jobStatus(scope, task);
      return (
        authorized() &&
        row?.attempt === claim?.attempt &&
        row?.state === "running" &&
        row.expires > now()
      );
    }
    const finish = (state: "succeeded" | "failed") =>
      sqliteTransaction((tx) => {
        const time = now();
        const valid = state === "failed" || authorized();
        if (!valid) return false;
        return (
          tx.run(
            sql`UPDATE scheduled_jobs SET state=${state},finished=${time} WHERE scope=${owner} AND task=${task} AND attempt=${claim.attempt} AND state='running' AND expires>${time}`,
          ).changes === 1
        );
      });
    try {
      if (!(await current())) throw new DomainAppError("Job lease or session expired");
      await dispatch({ ...claim, scope, current });
      if (!(await finish("succeeded")))
        throw new DomainAppError("Job lease or session expired");
    } catch (error) {
      await finish("failed");
      throw error;
    }
  };
}
