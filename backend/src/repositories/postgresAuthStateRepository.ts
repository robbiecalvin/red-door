import type { Pool, PoolClient } from "pg";

import { revokesAuthSessions, type AuthStateSnapshot, type Session, type StoredUser } from "../services/authService";

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asBoolean(value: unknown): boolean {
  return value === true;
}

function asNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "") return Number(value);
  return Number.NaN;
}

function asUserType(value: unknown): StoredUser["userType"] {
  return value === "subscriber" ? "subscriber" : "registered";
}

function asTier(value: unknown): StoredUser["tier"] {
  return value === "premium" ? "premium" : "free";
}

function asRole(value: unknown): StoredUser["role"] {
  return value === "admin" ? "admin" : "user";
}

function asMode(value: unknown): Session["mode"] {
  if (value === "date" || value === "hybrid") return value;
  return "cruise";
}

function asSessionUserType(value: unknown): Session["userType"] {
  if (value === "registered" || value === "subscriber") return value;
  return "guest";
}

function parseStoredUser(row: Record<string, unknown>): StoredUser | null {
  const id = asString(row.id);
  const email = asString(row.email);
  const passwordSaltB64 = asString(row.password_salt_b64);
  const passwordHashB64 = asString(row.password_hash_b64);
  const createdAtMs = asNumber(row.created_at_ms);
  if (!id || !email || !passwordSaltB64 || !passwordHashB64 || !Number.isFinite(createdAtMs)) {
    return null;
  }
  return {
    id,
    email,
    plusData: row.plus_data as StoredUser["plusData"],
    passwordResetTokenHash: typeof row.password_reset_token_hash === "string" ? row.password_reset_token_hash : undefined,
    passwordResetExpiresAtMs: row.password_reset_expires_at_ms == null ? undefined : asNumber(row.password_reset_expires_at_ms),
    phoneE164: asNullableString(row.phone_e164),
    userType: asUserType(row.user_type),
    tier: asTier(row.tier),
    plusExpiresAtMs: row.plus_expires_at_ms == null ? undefined : asNumber(row.plus_expires_at_ms),
    role: asRole(row.role),
    ageVerified: asBoolean(row.age_verified),
    emailVerified: asBoolean(row.email_verified),
    ...(row.verification_security && typeof row.verification_security === "object" ? (()=>{
      const security=row.verification_security as Record<string,unknown>;
      return {
        googleSubject: typeof security.googleSubject === "string" ? security.googleSubject : undefined,
        emailOwnershipVerifiedAtMs:typeof security.emailOwnershipVerifiedAtMs==="number"?security.emailOwnershipVerifiedAtMs:undefined,
        verificationLastSentAtMs:typeof security.verificationLastSentAtMs==="number"?security.verificationLastSentAtMs:undefined,
        verificationAttemptCount:typeof security.verificationAttemptCount==="number"?security.verificationAttemptCount:undefined,
        verificationAttemptStartedAtMs:typeof security.verificationAttemptStartedAtMs==="number"?security.verificationAttemptStartedAtMs:undefined,
      };
    })():{}),
    bannedAtMs: (() => {
      const n = row.banned_at_ms;
      if (n === null || n === undefined) return null;
      const v = asNumber(n);
      return Number.isFinite(v) ? v : null;
    })(),
    bannedReason: asNullableString(row.banned_reason),
    verificationCodeSaltB64: asNullableString(row.verification_code_salt_b64),
    verificationCodeHashB64: asNullableString(row.verification_code_hash_b64),
    verificationCodeExpiresAtMs: (() => {
      const n = row.verification_code_expires_at_ms;
      if (n === null || n === undefined) return null;
      const v = asNumber(n);
      return Number.isFinite(v) ? v : null;
    })(),
    passwordSaltB64,
    passwordHashB64,
    createdAtMs
  };
}

function parseSession(row: Record<string, unknown>): Session | null {
  const sessionToken = asString(row.session_token);
  const expiresAtMs = asNumber(row.expires_at_ms);
  if (!sessionToken || !Number.isFinite(expiresAtMs)) {
    return null;
  }
  const userIdRaw = row.user_id;
  return {
    sessionToken,
    userType: asSessionUserType(row.user_type),
    tier: asTier(row.tier),
    role: asRole(row.role),
    mode: asMode(row.mode),
    userId: typeof userIdRaw === "string" && userIdRaw.trim() !== "" ? userIdRaw : undefined,
    ageVerified: asBoolean(row.age_verified),
    hybridOptIn: asBoolean(row.hybrid_opt_in),
    expiresAtMs
  };
}

export class AuthStateConflictError extends Error {
  constructor() {
    super("Stored authentication state changed in another writer.");
  }
}

type AuthStateChecks = { users: readonly string[]; sessions: readonly string[]; absentUserId?: string };

export type AuthStateRepository = Readonly<{
  loadState(): Promise<AuthStateSnapshot>;
  saveState(state: AuthStateSnapshot, checks?: AuthStateChecks): Promise<void>;
}>;

export function createPostgresAuthStateRepository(pool: Pool): AuthStateRepository {
  // Track only rows this process has loaded or written. Absence from a local
  // snapshot does not establish ownership of a row written by another process.
  let usersBaseline = new Map<string, { value: string; version: string }>();
  let sessionsBaseline = new Map<string, { value: string; version: string }>();

  async function requireCurrent(
    client: PoolClient,
    table: "auth_users" | "auth_sessions",
    key: "id" | "session_token",
    id: string,
    version: string,
    deleting = false
  ) {
    const result = await client.query(`SELECT xmin::text AS version FROM ${table} WHERE ${key} = $1 FOR UPDATE`, [id]);
    if (deleting && !result.rows.length) return;
    if (result.rows[0]?.version !== version) throw new AuthStateConflictError();
  }

  return {
    async loadState(): Promise<AuthStateSnapshot> {
      const client = await pool.connect();
      let usersRes, sessionsRes;
      try {
        await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        usersRes = await client.query(
          `SELECT xmin::text AS version, id, email, phone_e164, user_type, tier, role, age_verified, email_verified, banned_at_ms, banned_reason,
                  verification_code_salt_b64, verification_code_hash_b64, verification_code_expires_at_ms,
                  password_salt_b64, password_hash_b64, created_at_ms, plus_expires_at_ms, plus_data, password_reset_token_hash, password_reset_expires_at_ms, verification_security
           FROM auth_users`
        );
        sessionsRes = await client.query(
          `SELECT xmin::text AS version, session_token, user_type, tier, role, mode, user_id, age_verified, hybrid_opt_in, expires_at_ms
           FROM auth_sessions`
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }

      const users: StoredUser[] = [];
      for (const row of usersRes.rows) {
        const parsed = parseStoredUser(row as Record<string, unknown>);
        if (!parsed) throw new Error("Invalid stored authentication user.");
        users.push(parsed);
      }

      const sessions: Session[] = [];
      for (const row of sessionsRes.rows) {
        const parsed = parseSession(row as Record<string, unknown>);
        if (!parsed) throw new Error("Invalid stored authentication session.");
        sessions.push(parsed);
      }

      usersBaseline = new Map(users.map((user, index) => [user.id, {
        value: JSON.stringify(user), version: usersRes.rows[index].version
      }]));
      sessionsBaseline = new Map(sessions.map((session, index) => [session.sessionToken, {
        value: JSON.stringify(session), version: sessionsRes.rows[index].version
      }]));
      return { users, sessions };
    },

    async saveState(state: AuthStateSnapshot, checks?: AuthStateChecks): Promise<void> {
      const nextUsers = new Map(usersBaseline);
      const nextSessions = new Map(sessionsBaseline);
      const userIds = new Set(state.users.map(user => user.id));
      const sessionIds = new Set(state.sessions.map(session => session.sessionToken));
      const changedUsers = state.users.filter(user => usersBaseline.get(user.id)?.value !== JSON.stringify(user));
      const changedSessions = state.sessions.filter(session => sessionsBaseline.get(session.sessionToken)?.value !== JSON.stringify(session));
      const deletedUsers = [...usersBaseline.keys()].filter(id => !userIds.has(id));
      const deletedSessions = [...sessionsBaseline.keys()].filter(id => !sessionIds.has(id));
      // Password resets, bans, promotions and erasures intentionally revoke
      // every session for the owner. A concurrent mode update to one of those
      // sessions must not prevent the owner-wide revocation from completing.
      // Standalone session removals retain their per-row version assertion.
      const ownerWideSessionDeletes = new Set([
        ...deletedUsers,
        ...changedUsers.filter(user => {
          const previous = usersBaseline.get(user.id);
          if (!previous) return false;
          const before = JSON.parse(previous.value) as StoredUser;
          return revokesAuthSessions(before, user) || (before.role !== "admin" && user.role === "admin");
        }).map(user => user.id)
      ]);
      if (!changedUsers.length && !changedSessions.length && !deletedUsers.length && !deletedSessions.length && !checks?.users.length && !checks?.sessions.length && !checks?.absentUserId) return;

      const client = await pool.connect();
      try {
        await client.query("BEGIN");

        for (const id of checks?.users ?? []) {
          const row = usersBaseline.get(id);
          if (!row) throw new AuthStateConflictError();
          await requireCurrent(client, "auth_users", "id", id, row.version);
        }
        for (const token of checks?.sessions ?? []) {
          const row = sessionsBaseline.get(token);
          const session = state.sessions.find(item => item.sessionToken === token);
          if (!row || !session) throw new AuthStateConflictError();
          if (session.userId) {
            const owner = usersBaseline.get(session.userId);
            if (!owner) throw new AuthStateConflictError();
            await requireCurrent(client, "auth_users", "id", session.userId, owner.version);
          }
          await requireCurrent(client, "auth_sessions", "session_token", token, row.version);
        }

        for (const id of deletedUsers) {
          await requireCurrent(client, "auth_users", "id", id, usersBaseline.get(id)!.version, true);
          await client.query("DELETE FROM auth_users WHERE id = $1", [id]);
          nextUsers.delete(id);
        }
        for (const user of changedUsers) {
          const previous = usersBaseline.get(user.id);
          if (previous) await requireCurrent(client, "auth_users", "id", user.id, previous.version);
          const result = await client.query(
            `INSERT INTO auth_users (
              id, email, phone_e164, user_type, tier, role, age_verified, email_verified, banned_at_ms, banned_reason,
              verification_code_salt_b64, verification_code_hash_b64, verification_code_expires_at_ms,
              password_salt_b64, password_hash_b64, created_at_ms, plus_expires_at_ms, plus_data, password_reset_token_hash, password_reset_expires_at_ms, verification_security
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
              $11, $12, $13,
              $14, $15, $16, $17, $18::jsonb, $19, $20, $21::jsonb
            )
            ${previous ? `ON CONFLICT (id) DO UPDATE SET
              email = EXCLUDED.email,
              phone_e164 = EXCLUDED.phone_e164,
              user_type = EXCLUDED.user_type,
              tier = EXCLUDED.tier,
              role = EXCLUDED.role,
              age_verified = EXCLUDED.age_verified,
              email_verified = EXCLUDED.email_verified,
              banned_at_ms = EXCLUDED.banned_at_ms,
              banned_reason = EXCLUDED.banned_reason,
              verification_code_salt_b64 = EXCLUDED.verification_code_salt_b64,
              verification_code_hash_b64 = EXCLUDED.verification_code_hash_b64,
              verification_code_expires_at_ms = EXCLUDED.verification_code_expires_at_ms,
              password_salt_b64 = EXCLUDED.password_salt_b64,
              password_hash_b64 = EXCLUDED.password_hash_b64,
              created_at_ms = EXCLUDED.created_at_ms,
              plus_expires_at_ms = EXCLUDED.plus_expires_at_ms, plus_data = EXCLUDED.plus_data,
              password_reset_token_hash = EXCLUDED.password_reset_token_hash, password_reset_expires_at_ms = EXCLUDED.password_reset_expires_at_ms, verification_security = EXCLUDED.verification_security` : ""}
            RETURNING xmin::text AS version`,
            [
              user.id,
              user.email,
              user.phoneE164,
              user.userType,
              user.tier,
              user.role,
              user.ageVerified,
              user.emailVerified,
              user.bannedAtMs,
              user.bannedReason,
              user.verificationCodeSaltB64,
              user.verificationCodeHashB64,
              user.verificationCodeExpiresAtMs,
              user.passwordSaltB64,
              user.passwordHashB64,
              user.createdAtMs, user.plusExpiresAtMs ?? null, JSON.stringify(user.plusData ?? {}), user.passwordResetTokenHash ?? null, user.passwordResetExpiresAtMs ?? null, JSON.stringify({googleSubject:user.googleSubject,emailOwnershipVerifiedAtMs:user.emailOwnershipVerifiedAtMs,verificationLastSentAtMs:user.verificationLastSentAtMs,verificationAttemptCount:user.verificationAttemptCount,verificationAttemptStartedAtMs:user.verificationAttemptStartedAtMs})
            ]
          );
          nextUsers.set(user.id, { value: JSON.stringify(user), version: result.rows[0].version });
        }

        for (const token of deletedSessions) {
          const baseline = sessionsBaseline.get(token)!;
          const previousSession = JSON.parse(baseline.value) as Session;
          if (!previousSession.userId || !ownerWideSessionDeletes.has(previousSession.userId)) {
            await requireCurrent(client, "auth_sessions", "session_token", token, baseline.version, true);
          }
          await client.query("DELETE FROM auth_sessions WHERE session_token = $1", [token]);
          nextSessions.delete(token);
        }
        for (const session of changedSessions) {
          if (session.userId) {
            const owner = nextUsers.get(session.userId);
            if (!owner) throw new AuthStateConflictError();
            await requireCurrent(client, "auth_users", "id", session.userId, owner.version);
          }
          const previous = sessionsBaseline.get(session.sessionToken);
          if (previous) await requireCurrent(client, "auth_sessions", "session_token", session.sessionToken, previous.version);
          const result = await client.query(
            `INSERT INTO auth_sessions (
              session_token, user_type, tier, role, mode, user_id, age_verified, hybrid_opt_in, expires_at_ms
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7, $8, $9
            )
            ${previous ? `ON CONFLICT (session_token) DO UPDATE SET
              user_type = EXCLUDED.user_type,
              tier = EXCLUDED.tier,
              role = EXCLUDED.role,
              mode = EXCLUDED.mode,
              user_id = EXCLUDED.user_id,
              age_verified = EXCLUDED.age_verified,
              hybrid_opt_in = EXCLUDED.hybrid_opt_in,
              expires_at_ms = EXCLUDED.expires_at_ms` : ""}
            RETURNING xmin::text AS version`,
            [
              session.sessionToken,
              session.userType,
              session.tier,
              session.role,
              session.mode,
              session.userId ?? null,
              session.ageVerified,
              session.hybridOptIn,
              session.expiresAtMs
            ]
          );
          nextSessions.set(session.sessionToken, { value: JSON.stringify(session), version: result.rows[0].version });
        }

        const revokedOwners = [...deletedUsers];
        for (const user of changedUsers) {
          const previous = usersBaseline.get(user.id);
          if (!previous) continue;
          const before = JSON.parse(previous.value) as StoredUser;
          if (revokesAuthSessions(before, user)) revokedOwners.push(user.id);
        }
        for (const id of revokedOwners) {
          const revoked = await client.query("DELETE FROM auth_sessions WHERE user_id = $1 RETURNING session_token", [id]);
          for (const row of revoked.rows) nextSessions.delete(row.session_token);
        }
        if (checks?.absentUserId) {
          // A retried deletion may have no local changes. Check the account
          // and its sessions in the same transaction as any remaining writes.
          const result = await client.query(
            `SELECT NOT EXISTS (SELECT 1 FROM auth_users WHERE id = $1)
                AND NOT EXISTS (SELECT 1 FROM auth_sessions WHERE user_id = $1) AS erased`,
            [checks.absentUserId]
          );
          if (result.rows[0]?.erased !== true) throw new AuthStateConflictError();
        }
        await client.query("COMMIT");
        usersBaseline = nextUsers;
        sessionsBaseline = nextSessions;
      } catch (e) {
        await client.query("ROLLBACK");
        if ((e as { code?: string } | null)?.code === "23505") throw new AuthStateConflictError();
        throw e;
      } finally {
        client.release();
      }
    }
  };
}
