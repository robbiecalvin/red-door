import { isDeepStrictEqual } from "node:util";
import { AuthStateConflictError, type AuthStateRepository } from "../repositories/postgresAuthStateRepository";
import { revokesAuthSessions, type AuthStateSnapshot, type Session, type StoredUser } from "./authService";

type RowChange<T> = { key: string; before?: T; after?: T };
type Operation = {
  users: RowChange<StoredUser>[];
  sessions: RowChange<Session>[];
  owners: ReadonlyMap<string, StoredUser | undefined>;
};
type Outcome = "saved" | "retryable" | "rejected";

const userKey = (user: StoredUser) => user.id;
const sessionKey = (session: Session) => session.sessionToken;

// Compare the durable projection. JSONB may reorder keys, and session
// hydration can populate Plus display fields which aren't stored in SQL.
function comparableUser(user?: StoredUser) {
  return user && JSON.parse(JSON.stringify({ ...user, plusData: user.plusData ?? {} }));
}
function comparableSession(session?: Session) {
  if (!session) return undefined;
  const { freePlus, plusExpiresAtMs, ...stored } = session;
  return JSON.parse(JSON.stringify({ ...stored, role: stored.role ?? "user" }));
}

function changes<T>(before: readonly T[], after: readonly T[], keyOf: (row: T) => string,
  project: (row?: T) => unknown): RowChange<T>[] {
  const previous = new Map(before.map(row => [keyOf(row), row]));
  const result: RowChange<T>[] = [];
  for (const row of after) {
    const key = keyOf(row);
    const old = previous.get(key);
    if (old !== row && !isDeepStrictEqual(project(old), project(row))) result.push({ key, before: old, after: row });
    previous.delete(key);
  }
  for (const [key, old] of previous) result.push({ key, before: old });
  return result;
}

function apply<T>(rows: readonly T[], edits: RowChange<T>[], keyOf: (row: T) => string,
  project: (row?: T) => unknown): T[] | null {
  const next = new Map(rows.map(row => [keyOf(row), row]));
  for (const { key, before, after } of edits) {
    if (!isDeepStrictEqual(project(next.get(key)), project(before))) return null;
    if (after) next.set(key, after);
    else next.delete(key);
  }
  return [...next.values()];
}

export function createAuthPersistence(repository: AuthStateRepository, initial: AuthStateSnapshot,
  replaceState: (state: AuthStateSnapshot) => AuthStateSnapshot) {
  let observed = initial;
  let committed = initial;
  let latest: Promise<Outcome> = Promise.resolve("saved");
  let unhealthy = false;
  let reloading = false;
  let reconcile = false;
  let recovery: Promise<boolean> | undefined;
  const pending: Operation[] = [];

  async function recover() {
    if (reloading) {
      committed = await repository.loadState();
      reloading = false;
    }
  }

  function publishIfDrained() {
    if (reconcile && !reloading && !pending.length) {
      observed = replaceState(committed);
      reconcile = false;
    }
  }

  function schedule(target?: Operation): Promise<Outcome> {
    const job = latest.then(async (): Promise<Outcome> => {
      let outcome: Outcome = "saved";
      try {
        await recover();
        while (target && pending.includes(target)) {
          const operation = pending[0];
          const users = apply(committed.users, operation.users, userKey, comparableUser);
          const sessions = apply(committed.sessions, operation.sessions, sessionKey, comparableSession);
          const validOwners = [...operation.owners].every(([id, before]) =>
            isDeepStrictEqual(comparableUser(committed.users.find(user => user.id === id)), comparableUser(before)));
          try {
            if (!users || !sessions || !validOwners) throw new AuthStateConflictError();
            const revokedOwners = new Set(operation.users.filter(({ before, after }) =>
              before && revokesAuthSessions(before, after)).map(({ key }) => key));
            const next = { users, sessions: sessions.filter(session => !session.userId || !revokedOwners.has(session.userId)) };
            await repository.saveState(next);
            committed = next;
            outcome = "saved";
          } catch (error) {
            if (!(error instanceof AuthStateConflictError)) throw error;
            outcome = "rejected";
            reloading = reconcile = true;
            console.error("[Badehaus X] Rejected a conflicting authentication change.");
          }
          pending.shift();
          if (reloading) await recover();
          if (operation === target) break;
        }
        unhealthy = false;
        return outcome;
      } catch {
        unhealthy = true;
        console.error("[Badehaus X] Failed to persist or reconcile authentication state.");
        return target && !pending.includes(target) && outcome === "rejected" ? outcome : "retryable";
      } finally {
        publishIfDrained();
      }
    });
    latest = job;
    return job;
  }

  return {
    enqueue(state: AuthStateSnapshot): void {
      const users = changes(observed.users, state.users, userKey, comparableUser);
      const sessions = changes(observed.sessions, state.sessions, sessionKey, comparableSession);
      const previousUsers = new Map(observed.users.map(user => [user.id, user]));
      const owners = new Map<string, StoredUser | undefined>();
      for (const { after } of sessions) {
        if (after?.userId) owners.set(after.userId, previousUsers.get(after.userId));
      }
      const operation = { users, sessions, owners };
      observed = state;
      pending.push(operation);
      void schedule(operation);
    },
    flush: () => latest,
    retry: () => schedule(pending[pending.length - 1]),
    healthy: () => !unhealthy && !reconcile,
    recovering: () => reconcile,
    recoverForRequest() {
      if (!recovery) {
        recovery = schedule(pending[pending.length - 1])
          .then(() => !reconcile)
          .finally(() => { recovery = undefined; });
      }
      return recovery;
    }
  };
}
