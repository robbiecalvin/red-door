import { isDeepStrictEqual } from "node:util";
import { AuthStateConflictError, type AuthStateRepository } from "../repositories/postgresAuthStateRepository";
import { revokesAuthSessions, type AuthStateSnapshot, type Session, type StoredUser } from "./authService";

type RowChange<T> = { key: string; before?: T; after?: T };
type Operation = {
  users: RowChange<StoredUser>[];
  sessions: RowChange<Session>[];
  owners: ReadonlyMap<string, StoredUser | undefined>;
  erasedUserId?: string;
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

function changes<T>(before: readonly T[], after: readonly T[], keyOf: (row: T) => string): RowChange<T>[] {
  const previous = new Map(before.map(row => [keyOf(row), row]));
  const result: RowChange<T>[] = [];
  for (const row of after) {
    const key = keyOf(row);
    const old = previous.get(key);
    if (old !== row) result.push({ key, before: old, after: row });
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
    if (after) {
      if (!isDeepStrictEqual(project(before), project(after))) next.set(key, after);
    }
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
          const checkedUsers = operation.users.filter(({ before, after }) => before && after &&
            isDeepStrictEqual(comparableUser(before), comparableUser(after))).map(({ key }) => key);
          const checkedSessions = operation.sessions.filter(({ before, after }) => before && after &&
            isDeepStrictEqual(comparableSession(before), comparableSession(after))).map(({ key }) => key);
          const assertionOnly = checkedUsers.length + checkedSessions.length > 0 &&
            checkedUsers.length === operation.users.length && checkedSessions.length === operation.sessions.length;
          try {
            if (!users || !sessions || !validOwners || !(operation.users.length || operation.sessions.length || operation.erasedUserId)) {
              throw new AuthStateConflictError();
            }
            const revokedOwners = new Set(operation.users.filter(({ before, after }) =>
              before && revokesAuthSessions(before, after)).map(({ key }) => key));
            const next = { users, sessions: sessions.filter(session => !session.userId || !revokedOwners.has(session.userId)) };
            // A no-op still relies on a durable row. If only its SQL version
            // moved, reload once and recheck the requested state without a write.
            try {
              await repository.saveState(next, {
                users: checkedUsers, sessions: checkedSessions, absentUserId: operation.erasedUserId
              });
            } catch (error) {
              if (!(error instanceof AuthStateConflictError) || !assertionOnly || operation.erasedUserId) throw error;
              reloading = reconcile = true;
              await recover();
              if (!apply(committed.users, operation.users, userKey, comparableUser) ||
                  !apply(committed.sessions, operation.sessions, sessionKey, comparableSession) ||
                  ![...operation.owners].every(([id, before]) =>
                    isDeepStrictEqual(comparableUser(committed.users.find(user => user.id === id)), comparableUser(before)))) {
                throw error;
              }
              await repository.saveState(committed, { users: checkedUsers, sessions: checkedSessions });
              pending.shift();
              outcome = "saved";
              if (operation === target) break;
              continue;
            }
            committed = next;
            outcome = "saved";
          } catch (error) {
            reloading = reconcile = true;
            if (!(error instanceof AuthStateConflictError)) {
              // This request will return 503. Reload to resolve any uncertain
              // commit, and never automatically submit its mutation again.
              pending.shift();
              throw error;
            }
            outcome = "rejected";
            console.error("[Badehaus X] Rejected a conflicting authentication change.");
          }
          pending.shift();
          if (reloading) await recover();
          if (operation === target) break;
        }
        unhealthy = false;
        return outcome;
      } catch {
        // A queued caller whose reload failed receives 503 as well. Its
        // mutation must not be replayed later without that caller retrying.
        const index = target ? pending.indexOf(target) : -1;
        if (index >= 0) pending.splice(index, 1);
        unhealthy = true;
        console.error("[Badehaus X] Failed to persist or reconcile authentication state.");
        return index < 0 && outcome === "rejected" ? outcome : "retryable";
      } finally {
        publishIfDrained();
      }
    });
    latest = job;
    return job;
  }

  return {
    enqueue(state: AuthStateSnapshot, erasedUserId?: string): void {
      const users = changes(observed.users, state.users, userKey);
      const sessions = changes(observed.sessions, state.sessions, sessionKey);
      const previousUsers = new Map(observed.users.map(user => [user.id, user]));
      const owners = new Map<string, StoredUser | undefined>();
      for (const { after } of sessions) {
        if (after?.userId) owners.set(after.userId, previousUsers.get(after.userId));
      }
      const operation = { users, sessions, owners, erasedUserId };
      observed = state;
      pending.push(operation);
      void schedule(operation);
    },
    flush: () => latest,
    healthy: () => !unhealthy && !reconcile,
    recoverForRequest() {
      // PostgreSQL may be shared by multiple application processes. Refresh
      // an otherwise-idle snapshot before serving a protected request so a
      // revocation committed by another process is observed here as well.
      if (!pending.length && !reloading && !reconcile) {
        reloading = reconcile = true;
      }
      if (!recovery) {
        recovery = schedule(pending[pending.length - 1])
          .then(() => !unhealthy && !reconcile)
          .finally(() => { recovery = undefined; });
      }
      return recovery;
    }
  };
}
