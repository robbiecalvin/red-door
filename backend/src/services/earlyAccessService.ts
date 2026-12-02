import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export type ErrorCode = "INVALID_INPUT" | "MEMBERSHIP_CODE_NOT_FOUND";

export type ServiceError = Readonly<{
  code: ErrorCode;
  message: string;
  context?: Record<string, unknown>;
}>;

type ResultOk<T> = Readonly<{ ok: true; value: T }>;
type ResultErr = Readonly<{ ok: false; error: ServiceError }>;
export type Result<T> = ResultOk<T> | ResultErr;

export type EarlyAccessSignup = Readonly<{
  name: string;
  email: string;
  membershipCode: string;
  createdAtMs: number;
}>;

export type EarlyAccessSignupRecord = EarlyAccessSignup &
  Readonly<{
    existing: boolean;
  }>;

type PersistedStore = Readonly<{
  version: 1;
  signups: ReadonlyArray<PersistedSignup>;
}>;

type PersistedSignup = EarlyAccessSignup & Readonly<{
  notificationDeliveredAtMs?: number;
  notificationNextAttemptAtMs?: number;
  notificationAttempts?: number;
  notificationClaimedUntilMs?: number;
}>;

export type EarlyAccessServiceDeps = Readonly<{
  filePath?: string;
  nowMs?: () => number;
  membershipCodeGenerator?: () => string;
}>;

export type EarlyAccessService = Readonly<{
  registerInterest(name: string, email: string): Promise<Result<EarlyAccessSignupRecord>>;
  validateMembershipCode(membershipCode: string): Promise<Result<EarlyAccessSignup>>;
  claimPendingNotifications(nowMs?: number, limit?: number): Promise<ReadonlyArray<EarlyAccessSignup>>;
  completeNotification(email: string, delivered: boolean, nowMs?: number): Promise<void>;
}>;

const DEFAULT_STORE_FILE_PATH = path.resolve(process.cwd(), "backend/.data/early-access-signups.json");
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function ok<T>(value: T): ResultOk<T> {
  return { ok: true, value };
}

function err(code: ErrorCode, message: string, context?: Record<string, unknown>): ResultErr {
  return { ok: false, error: context ? { code, message, context } : { code, message } };
}

function normalizeName(value: string): string {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

function normalizeEmail(value: string): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function normalizeMembershipCode(value: string): string {
  return typeof value === "string" ? value.trim().toUpperCase() : "";
}

function validateName(name: string): Result<string> {
  const normalized = normalizeName(name);
  if (normalized.length < 2 || normalized.length > 80) {
    return err("INVALID_INPUT", "Name must be between 2 and 80 characters.");
  }
  return ok(normalized);
}

function validateEmail(email: string): Result<string> {
  const normalized = normalizeEmail(email);
  if (!EMAIL_PATTERN.test(normalized)) {
    return err("INVALID_INPUT", "Enter a valid email address.");
  }
  return ok(normalized);
}

function defaultMembershipCodeGenerator(): string {
  return `RED-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

function publicSignup(signup: PersistedSignup): EarlyAccessSignup {
  return {
    name: signup.name,
    email: signup.email,
    membershipCode: signup.membershipCode,
    createdAtMs: signup.createdAtMs
  };
}

async function readStore(filePath: string): Promise<PersistedStore> {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<PersistedStore>;
    if (parsed.version !== 1 || !Array.isArray(parsed.signups)) {
      throw new Error("Invalid early access store format.");
    }
    const signups: PersistedSignup[] = [];
    for (const row of parsed.signups) {
      if (!row || typeof row !== "object") {
        throw new Error("Invalid early access signup record.");
      }
      const signup = row as Partial<PersistedSignup>;
      const name = normalizeName(String(signup.name ?? ""));
      const email = normalizeEmail(String(signup.email ?? ""));
      const membershipCode = normalizeMembershipCode(String(signup.membershipCode ?? ""));
      const createdAtMs = Number(signup.createdAtMs);
      if (!name || !email || !membershipCode || !Number.isFinite(createdAtMs) || createdAtMs <= 0) {
        throw new Error("Invalid early access signup record.");
      }
      const deliveredAtRaw = Number(signup.notificationDeliveredAtMs);
      const nextAttemptRaw = Number(signup.notificationNextAttemptAtMs);
      const attemptsRaw = Number(signup.notificationAttempts);
      const claimedUntilRaw = Number(signup.notificationClaimedUntilMs);
      signups.push({
        name, email, membershipCode, createdAtMs: Math.trunc(createdAtMs),
        ...(Number.isFinite(deliveredAtRaw) && deliveredAtRaw > 0 ? { notificationDeliveredAtMs: Math.trunc(deliveredAtRaw) } : {}),
        ...(Number.isFinite(nextAttemptRaw) && nextAttemptRaw > 0 ? { notificationNextAttemptAtMs: Math.trunc(nextAttemptRaw) } : {}),
        ...(Number.isFinite(attemptsRaw) && attemptsRaw > 0 ? { notificationAttempts: Math.trunc(attemptsRaw) } : {}),
        ...(Number.isFinite(claimedUntilRaw) && claimedUntilRaw > 0 ? { notificationClaimedUntilMs: Math.trunc(claimedUntilRaw) } : {})
      });
    }
    return { version: 1, signups };
  } catch (error) {
    const maybeNodeError = error as NodeJS.ErrnoException;
    if (maybeNodeError?.code === "ENOENT") {
      return { version: 1, signups: [] };
    }
    throw error;
  }
}

async function writeStore(filePath: string, store: PersistedStore): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = filePath + "." + crypto.randomUUID() + ".tmp";
  try {
    await fs.writeFile(temporary, JSON.stringify(store, null, 2), { flag: "wx", mode: 0o600 });
    await fs.rename(temporary, filePath);
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {
      console.error("[Badehaus X] Could not remove a staged signup file.");
    });
  }
}

export function createEarlyAccessService(deps: EarlyAccessServiceDeps = {}): EarlyAccessService {
  const filePath = deps.filePath ?? DEFAULT_STORE_FILE_PATH;
  const nowMs = deps.nowMs ?? (() => Date.now());
  const membershipCodeGenerator = deps.membershipCodeGenerator ?? defaultMembershipCodeGenerator;

  let queue = Promise.resolve();

  async function withLock<T>(work: () => Promise<T>): Promise<T> {
    const next = queue.then(work, work);
    queue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  async function nextMembershipCode(store: PersistedStore): Promise<string> {
    const existing = new Set(store.signups.map((signup) => signup.membershipCode));
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const code = normalizeMembershipCode(membershipCodeGenerator());
      if (!code) continue;
      if (!existing.has(code)) return code;
    }
    throw new Error("Unable to generate a unique membership code.");
  }

  return {
    async registerInterest(name: string, email: string): Promise<Result<EarlyAccessSignupRecord>> {
      return withLock(async () => {
        const normalizedName = validateName(name);
        if (!normalizedName.ok) return normalizedName;
        const normalizedEmail = validateEmail(email);
        if (!normalizedEmail.ok) return normalizedEmail;

        const store = await readStore(filePath);
        const existing = store.signups.find((signup) => signup.email === normalizedEmail.value);
        if (existing) {
          return ok({ ...publicSignup(existing), existing: true });
        }

        const createdAtMs = nowMs();
        const membershipCode = await nextMembershipCode(store);
        const signup: PersistedSignup = {
          name: normalizedName.value,
          email: normalizedEmail.value,
          membershipCode,
          createdAtMs
        };
        await writeStore(filePath, { version: 1, signups: [...store.signups, signup] });
        return ok({ ...publicSignup(signup), existing: false });
      });
    },

    async validateMembershipCode(membershipCode: string): Promise<Result<EarlyAccessSignup>> {
      return withLock(async () => {
        const normalizedCode = normalizeMembershipCode(membershipCode);
        if (!normalizedCode) {
          return err("INVALID_INPUT", "Membership code is required.");
        }
        const store = await readStore(filePath);
        const signup = store.signups.find((entry) => entry.membershipCode === normalizedCode);
        if (!signup) {
          return err("MEMBERSHIP_CODE_NOT_FOUND", "Membership code not found.");
        }
        return ok(publicSignup(signup));
      });
    },

    async claimPendingNotifications(at = nowMs(), limit = 20): Promise<ReadonlyArray<EarlyAccessSignup>> {
      return withLock(async () => {
        const store = await readStore(filePath);
        const eligible = store.signups
          .filter(signup => signup.notificationDeliveredAtMs === undefined &&
            (signup.notificationNextAttemptAtMs === undefined || signup.notificationNextAttemptAtMs <= at) &&
            (signup.notificationClaimedUntilMs === undefined || signup.notificationClaimedUntilMs <= at))
          .slice(0, Math.max(1, Math.min(100, Math.trunc(limit))));
        if (!eligible.length) return [];
        const claimedUntilMs = at + 5 * 60_000;
        const claimedEmails = new Set(eligible.map(signup => signup.email));
        await writeStore(filePath, {
          version: 1,
          signups: store.signups.map(signup => claimedEmails.has(signup.email)
            ? { ...signup, notificationClaimedUntilMs: claimedUntilMs }
            : signup)
        });
        return eligible.map(publicSignup);
      });
    },

    async completeNotification(email: string, delivered: boolean, at = nowMs()): Promise<void> {
      await withLock(async () => {
        const store = await readStore(filePath);
        const index = store.signups.findIndex(signup => signup.email === normalizeEmail(email));
        if (index < 0) return;
        const current = store.signups[index];
        if (current.notificationDeliveredAtMs !== undefined) return;
        const next = [...store.signups];
        if (delivered) {
          const { notificationNextAttemptAtMs: _next, notificationAttempts: _attempts, notificationClaimedUntilMs: _claim, ...base } = current;
          next[index] = { ...base, notificationDeliveredAtMs: Math.trunc(at) };
        } else {
          const attempts = (current.notificationAttempts ?? 0) + 1;
          const delay = Math.min(60 * 60_000, 30_000 * (2 ** Math.min(attempts - 1, 7)));
          next[index] = { ...current, notificationAttempts: attempts, notificationNextAttemptAtMs: Math.trunc(at + delay), notificationClaimedUntilMs: undefined };
        }
        await writeStore(filePath, { version: 1, signups: next });
      });
    }
  };
}
