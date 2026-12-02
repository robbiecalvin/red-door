import type { PolicyAcceptance } from "../../../shared/registrationPolicy";
import { MARKETING_CONSENT_VERSION } from "../../../shared/marketing";
import { effectivePlusExpiry, hasPlus, launchGrant, promoCode as normalizePromoCode, PROVIDER_LAUNCH_CODE, type PlusData } from "../../../shared/plus";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import jwt from "jsonwebtoken";

import * as modeService from "./modeService";

export type UserType = "guest" | "registered" | "subscriber";
export type SubscriptionTier = "free" | "premium";
export type Mode = "cruise" | "date" | "hybrid";
export type UserRole = "user" | "admin";

export type ErrorCode =
  | "INVALID_SESSION"
  | "UNAUTHORIZED_ACTION"
  | "RATE_LIMITED"
  | "AGE_GATE_REQUIRED"
  | "ANONYMOUS_FORBIDDEN"
  | "INVALID_MODE_TRANSITION"
  | "EMAIL_VERIFICATION_REQUIRED"
  | "INVALID_VERIFICATION_CODE"
  | "USER_NOT_FOUND"
  | "USER_BANNED"
  | "STORAGE_ERROR";

export type ServiceError = {
  code: ErrorCode;
  message: string;
  context?: Record<string, unknown>;
};

type ResultOk<T> = { ok: true; value: T };
type ResultErr = { ok: false; error: ServiceError };
export type Result<T> = ResultOk<T> | ResultErr;

export type StoredUser = Readonly<{
  id: string;
  email: string;
  phoneE164: string | null;
  userType: Exclude<UserType, "guest">;
  tier: SubscriptionTier;
  plusExpiresAtMs?: number;
  plusData?: PlusData;
  role?: UserRole;
  ageVerified: boolean;
  emailVerified: boolean;
  emailOwnershipVerifiedAtMs?: number;
  googleSubject?: string;
  verificationLastSentAtMs?: number;
  verificationAttemptCount?: number;
  verificationAttemptStartedAtMs?: number;
  bannedAtMs?: number | null;
  bannedReason?: string | null;
  verificationCodeSaltB64: string | null;
  verificationCodeHashB64: string | null;
  verificationCodeExpiresAtMs: number | null;
  passwordSaltB64: string;
  passwordHashB64: string;
  passwordResetTokenHash?: string;
  passwordResetExpiresAtMs?: number;
  createdAtMs: number;
}>;

export type Session = Readonly<{
  sessionToken: string;
  freePlus?: boolean;
  userType: UserType;
  tier: SubscriptionTier;
  plusExpiresAtMs?: number;
  role?: UserRole;
  mode: Mode;
  userId?: string;
  ageVerified: boolean;
  hybridOptIn: boolean;
  expiresAtMs: number;
}>;

export type RegisterResult = Readonly<{
  delivery?: Promise<boolean>;
  email: string;
  verificationRequired: true;
}>;

export type LoginResult = VerifyEmailResult;
export type GoogleIdentity = Readonly<{ email: string; subject: string }>;

export type VerifyEmailResult = Readonly<{
  user: Pick<StoredUser, "id" | "email" | "userType" | "tier" | "role" | "bannedAtMs" | "bannedReason">;
  jwt: string;
  session: Session;
}>;

export type GuestSessionResult = Readonly<{
  session: Session;
}>;

export type AuthService = Readonly<{
  requestPasswordReset(email: unknown): { email: string; token: string } | null;
  resetPassword(token: unknown, password: unknown): Result<void>;
  createGuestSession(): Result<GuestSessionResult>;
  register(email: string, password: string, phoneE164: string, promoCode?: string, analyticsConsent?: boolean, marketingConsent?: boolean, acceptedPolicy?: PolicyAcceptance): Result<RegisterResult>;
  verifyEmail(email: string, code: string): Result<VerifyEmailResult>;
  resendVerificationCode(email: string): Result<RegisterResult>;
  login(email: string, password: string): Result<VerifyEmailResult>;
  loginWithGoogle(identity: GoogleIdentity): Result<LoginResult>;
  linkGoogle(userId: string, identity: GoogleIdentity): Result<LoginResult>;
  registerWithGoogle(identity: GoogleIdentity, age: number, phoneE164: string, promoCode?: string, analyticsConsent?: boolean, marketingConsent?: boolean, acceptedPolicy?: PolicyAcceptance): Result<LoginResult>;
  resolveJWT(token: string): Result<Session>;
  issueJWT(user: Pick<StoredUser, "id" | "email" | "userType" | "tier" | "role">): Result<string>;
  getSession(sessionToken: string): Result<Session>;
  verifyAge(sessionToken: string, ageYears: number): Result<Session>;
  setHybridOptIn(sessionToken: string, optIn: boolean): Result<Session>;
  setMode(sessionToken: string, mode: Mode): Result<Session>;
  listRegisteredUserIds(): ReadonlyArray<string>;
  listUsers(): ReadonlyArray<Pick<StoredUser, "id" | "email" | "userType" | "tier" | "role" | "ageVerified" | "emailVerified" | "bannedAtMs" | "bannedReason" | "createdAtMs">>;
  banUser(userId: unknown, reason: unknown): Result<Pick<StoredUser, "id" | "bannedAtMs" | "bannedReason">>;
  unbanUser(userId: unknown): Result<Pick<StoredUser, "id" | "bannedAtMs" | "bannedReason">>;
  adminCreateUser(email: string, password: string, phoneE164: string | null, userType: UserType, tier: SubscriptionTier, role: UserRole, provisioning?: { createdAtMs?: number; data?: PlusData; requireEmailVerification?: true }): Result<StoredUser>;
  getUser(userId: string): StoredUser | undefined;
  updatePlus(userId: string, update: { phoneE164?: string; tier?: SubscriptionTier; plusExpiresAtMs?: number; plusData?: PlusData }): Result<StoredUser>;
  persistLocalUsers(): void;
  pruneExpiredSessions(): void;
  snapshotState(): AuthStateSnapshot;
  replaceState(state: AuthStateSnapshot): void;
  eraseUser(userId: string): void;
}>;

export function revokesAuthSessions(before: StoredUser, after?: StoredUser): boolean {
  return !after || before.passwordHashB64 !== after.passwordHashB64 ||
    (typeof after.bannedAtMs === "number" && before.bannedAtMs !== after.bannedAtMs);
}

export type AuthStateSnapshot = Readonly<{
  users: ReadonlyArray<StoredUser>;
  sessions: ReadonlyArray<Session>;
}>;

export type AuthServiceDeps = Readonly<{
  jwtSecret: string;
  freePlus?: boolean;
  nowMs?: () => number;
  guestSessionLifetimeMinutes?: number;
  userStoreFilePath?: string;
  verificationCodeTtlMinutes?: number;
  verificationCodeGenerator?: () => string;
  skipEmailVerification?: boolean;
  emailOnlyVerification?: boolean;
  initialState?: AuthStateSnapshot;
  onStateChanged?: (state: AuthStateSnapshot, erasedUserId?: string) => void;
  onVerificationCodeIssued?: (
    destination: string,
    code: string,
    channel: "sms" | "email",
    user: Pick<StoredUser, "email" | "phoneE164" | "id">
  ) => unknown;
  adminEmails?: ReadonlyArray<string>;
}>;

const DEFAULT_GUEST_SESSION_LIFETIME_MINUTES = 120;
const PASSWORD_SCRYPT_N = 16384;
const PASSWORD_SCRYPT_R = 8;
const PASSWORD_SCRYPT_P = 1;
const PASSWORD_HASH_BYTES = 64;
const PASSWORD_SALT_BYTES = 16;
const DEFAULT_VERIFICATION_CODE_TTL_MINUTES = 15;
const DEFAULT_USER_STORE_FILE_PATH = path.resolve(process.cwd(), "backend/.data/auth-users.json");

function err(code: ErrorCode, message: string, context?: Record<string, unknown>): ResultErr {
  const error: ServiceError = context ? { code, message, context } : { code, message };
  return { ok: false, error };
}

function ok<T>(value: T): ResultOk<T> {
  return { ok: true, value };
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function normalizeRole(value: unknown): UserRole {
  return value === "admin" ? "admin" : "user";
}

function isLikelyValidEmail(email: string): boolean {
  // Minimal deterministic validation; format correctness beyond this is not defined in product docs.
  const value = normalizeEmail(email);
  if (value.length < 3) return false;
  const at = value.indexOf("@");
  if (at <= 0) return false;
  if (at !== value.lastIndexOf("@")) return false;
  const dot = value.indexOf(".", at + 2);
  if (dot === -1) return false;
  return true;
}

function isLikelyValidPhoneE164(phone: string): boolean {
  return /^\+[1-9]\d{7,14}$/.test(phone.trim());
}

function isStrongPassword(password: string): boolean {
  if (typeof password !== "string" || password.length < 10) return false;
  const hasLower = /[a-z]/.test(password);
  const hasUpper = /[A-Z]/.test(password);
  const hasDigit = /\d/.test(password);
  const hasSymbol = /[^A-Za-z0-9]/.test(password);
  return hasLower && hasUpper && hasDigit && hasSymbol;
}

function hashPassword(password: string, salt: Buffer): Buffer {
  return crypto.scryptSync(password, salt, PASSWORD_HASH_BYTES, {
    N: PASSWORD_SCRYPT_N,
    r: PASSWORD_SCRYPT_R,
    p: PASSWORD_SCRYPT_P
  });
}

function safeEqual(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function createAuthService(deps: AuthServiceDeps): AuthService {
  const nowMs = deps.nowMs ?? (() => Date.now());
  const guestSessionLifetimeMinutes = deps.guestSessionLifetimeMinutes ?? DEFAULT_GUEST_SESSION_LIFETIME_MINUTES;
  const verificationCodeTtlMinutes = deps.verificationCodeTtlMinutes ?? DEFAULT_VERIFICATION_CODE_TTL_MINUTES;
  const skipEmailVerification = deps.skipEmailVerification === true;
  const jwtSecret = deps.jwtSecret;
  const userStoreFilePath = deps.userStoreFilePath ?? DEFAULT_USER_STORE_FILE_PATH;
  const useFilePersistence = deps.initialState === undefined;
  const codeGenerator =
    deps.verificationCodeGenerator ??
    (() => {
      const n = crypto.randomInt(0, 1_000_000);
      return String(n).padStart(6, "0");
    });
  const onVerificationCodeIssued =
    deps.onVerificationCodeIssued ??
    ((destination: string, code: string, channel: "sms" | "email") => {
      // Dev fallback when no SMTP provider is configured.
      console.warn("[Badehaus X] Verification delivery is not configured.");
    });
  const onStateChanged = deps.onStateChanged;
  const adminEmails = new Set((deps.adminEmails ?? []).map((value) => normalizeEmail(value)).filter((value) => value.length > 0));

  if (typeof jwtSecret !== "string" || jwtSecret.trim() === "") {
    // Deterministic, explicit failure: without a secret we cannot issue/verify JWTs.
    throw new Error("AuthService requires a non-empty jwtSecret.");
  }
  if (!Number.isFinite(guestSessionLifetimeMinutes) || guestSessionLifetimeMinutes <= 0) {
    throw new Error("AuthService requires a positive guestSessionLifetimeMinutes.");
  }
  if (!Number.isFinite(verificationCodeTtlMinutes) || verificationCodeTtlMinutes <= 0) {
    throw new Error("AuthService requires a positive verificationCodeTtlMinutes.");
  }

  const usersByEmail = new Map<string, StoredUser>();
  const usersById = new Map<string, StoredUser>();
  const sessionsByToken = new Map<string, Session>();

  function snapshotStateInternal(): AuthStateSnapshot {
    return {
      users: Array.from(usersById.values()),
      sessions: Array.from(sessionsByToken.values())
    };
  }

  function notifyStateChanged(erasedUserId?: string): void {
    if (!onStateChanged) return;
    try {
      onStateChanged(snapshotStateInternal(), erasedUserId);
    } catch {
      // Persistence hooks are best-effort and must not break auth paths.
    }
  }

  function persistUsers(): void {
    if (!useFilePersistence) return;
    const dir = path.dirname(userStoreFilePath);
    fs.mkdirSync(dir, { recursive: true });
    const payload = {
      version: 1,
      users: Array.from(usersById.values())
    };
    fs.writeFileSync(userStoreFilePath + ".tmp", JSON.stringify(payload), { mode: 0o600 });
    fs.chmodSync(userStoreFilePath + ".tmp", 0o600);
    fs.renameSync(userStoreFilePath + ".tmp", userStoreFilePath);
  }

  function loadUsers(): void {
    if (!fs.existsSync(userStoreFilePath)) {
      return;
    }
    const raw = fs.readFileSync(userStoreFilePath, "utf8");
    if (!raw.trim()) return;
    const parsed = JSON.parse(raw) as { version?: unknown; users?: unknown };
    if (parsed.version !== 1 || !Array.isArray(parsed.users)) {
      throw new Error("Invalid auth user store format.");
    }
    for (const candidate of parsed.users) {
      if (typeof candidate !== "object" || candidate === null) continue;
      const c = candidate as Record<string, unknown>;
      if (
        typeof c.id !== "string" ||
        typeof c.email !== "string" ||
        !(typeof c.phoneE164 === "string" || c.phoneE164 === null || c.phoneE164 === undefined) ||
        (c.userType !== "registered" && c.userType !== "subscriber") ||
        (c.tier !== "free" && c.tier !== "premium") ||
        !(c.role === "admin" || c.role === "user" || c.role === undefined) ||
        !(typeof c.ageVerified === "boolean" || c.ageVerified === undefined) ||
        typeof c.emailVerified !== "boolean" ||
        !(typeof c.bannedAtMs === "number" || c.bannedAtMs === null || c.bannedAtMs === undefined) ||
        !(typeof c.bannedReason === "string" || c.bannedReason === null || c.bannedReason === undefined) ||
        !(typeof c.verificationCodeSaltB64 === "string" || c.verificationCodeSaltB64 === null) ||
        !(typeof c.verificationCodeHashB64 === "string" || c.verificationCodeHashB64 === null) ||
        !(typeof c.verificationCodeExpiresAtMs === "number" || c.verificationCodeExpiresAtMs === null) ||
        typeof c.passwordSaltB64 !== "string" ||
        typeof c.passwordHashB64 !== "string" ||
        typeof c.createdAtMs !== "number"
      ) {
        continue;
      }
      const normalizedEmail = normalizeEmail(c.email);
      const user: StoredUser = {
        id: c.id,
        email: normalizedEmail,
        phoneE164: typeof c.phoneE164 === "string" ? c.phoneE164 : null,
        userType: c.userType,
        tier: c.tier,
        plusExpiresAtMs: typeof c.plusExpiresAtMs === "number" ? c.plusExpiresAtMs : undefined,
        plusData: c.plusData && typeof c.plusData === "object" ? c.plusData as PlusData : undefined,
        role: c.role === "admin" ? "admin" : "user",
        ageVerified: c.ageVerified === true,
        emailVerified: c.emailVerified,
        googleSubject: typeof c.googleSubject === "string" ? c.googleSubject : undefined,
        emailOwnershipVerifiedAtMs: typeof c.emailOwnershipVerifiedAtMs === "number" ? c.emailOwnershipVerifiedAtMs : undefined,
        verificationLastSentAtMs: typeof c.verificationLastSentAtMs === "number" ? c.verificationLastSentAtMs : undefined,
        verificationAttemptCount: typeof c.verificationAttemptCount === "number" ? c.verificationAttemptCount : undefined,
        verificationAttemptStartedAtMs: typeof c.verificationAttemptStartedAtMs === "number" ? c.verificationAttemptStartedAtMs : undefined,
        bannedAtMs: typeof c.bannedAtMs === "number" ? c.bannedAtMs : null,
        bannedReason: typeof c.bannedReason === "string" ? c.bannedReason : null,
        verificationCodeSaltB64: c.verificationCodeSaltB64,
        verificationCodeHashB64: c.verificationCodeHashB64,
        verificationCodeExpiresAtMs: c.verificationCodeExpiresAtMs,
        passwordSaltB64: c.passwordSaltB64,
        passwordHashB64: c.passwordHashB64,
        passwordResetTokenHash: typeof c.passwordResetTokenHash === "string" ? c.passwordResetTokenHash : undefined,
        passwordResetExpiresAtMs: typeof c.passwordResetExpiresAtMs === "number" ? c.passwordResetExpiresAtMs : undefined,
        createdAtMs: c.createdAtMs
      };
      usersByEmail.set(user.email, user);
      usersById.set(user.id, user);
    }
  }

  function hydrateInitialState(state: AuthStateSnapshot): void {
    for (const candidate of state.users) {
      if (!candidate || typeof candidate !== "object") continue;
      const normalizedEmail = normalizeEmail(candidate.email);
      const user: StoredUser = {
        ...candidate,
        email: normalizedEmail,
        role: candidate.role === "admin" ? "admin" : "user",
        bannedAtMs: typeof candidate.bannedAtMs === "number" ? candidate.bannedAtMs : null,
        bannedReason: typeof candidate.bannedReason === "string" ? candidate.bannedReason : null
      };
      usersById.set(user.id, user);
      usersByEmail.set(user.email, user);
    }
    for (const session of state.sessions) {
      if (!session || typeof session !== "object") continue;
      if (typeof session.sessionToken !== "string" || session.sessionToken.trim() === "") continue;
      sessionsByToken.set(session.sessionToken, { ...session, role: normalizeRole(session.role) });
    }
  }

  function userPublic(user: StoredUser): Pick<StoredUser, "id" | "email" | "userType" | "tier" | "role" | "bannedAtMs" | "bannedReason"> {
    return {
      id: user.id,
      email: user.email,
      userType: user.userType,
      tier: user.tier,
      role: normalizeRole(user.role),
      bannedAtMs: typeof user.bannedAtMs === "number" ? user.bannedAtMs : null,
      bannedReason: typeof user.bannedReason === "string" ? user.bannedReason : null
    };
  }

  function assertNotBanned(user: StoredUser): Result<void> {
    if (typeof user.bannedAtMs !== "number") return ok(undefined);
    return err("USER_BANNED", "User account is banned.", {
      userId: user.id,
      bannedAtMs: user.bannedAtMs,
      reason: typeof user.bannedReason === "string" ? user.bannedReason : undefined
    });
  }

  function setVerificationCode(user: StoredUser, now: number): void | Promise<boolean> {
    const code = codeGenerator();
    if (!/^\d{6}$/.test(code)) {
      throw new Error("Verification code generator must return a 6-digit code.");
    }
    const salt = crypto.randomBytes(PASSWORD_SALT_BYTES);
    const hash = hashPassword(code, salt);
    const updated: StoredUser = {
      ...user,
      verificationLastSentAtMs: now,
      verificationCodeSaltB64: salt.toString("base64"),
      verificationCodeHashB64: hash.toString("base64"),
      verificationCodeExpiresAtMs: now + verificationCodeTtlMinutes * 60 * 1000
    };
    usersByEmail.set(updated.email, updated);
    usersById.set(updated.id, updated);
    persistUsers();
    const destination = deps.emailOnlyVerification || adminEmails.has(updated.email) ? updated.email : typeof updated.phoneE164 === "string" && isLikelyValidPhoneE164(updated.phoneE164) ? updated.phoneE164 : updated.email;
    const channel: "sms" | "email" = destination === updated.email ? "email" : "sms";
    const delivery = onVerificationCodeIssued(destination, code, channel, {
      id: updated.id,
      email: updated.email,
      phoneE164: updated.phoneE164
    });
    if (delivery instanceof Promise) return delivery.then(value => value === true, () => false);
  }

  if (deps.initialState) {
    hydrateInitialState(deps.initialState);
  } else {
    loadUsers();
  }

  function issueJWTInternal(
    user: Pick<StoredUser, "id" | "email" | "userType" | "tier" | "role">,
    issuedAtMs: number,
    sessionToken?: string
  ): string {
    return jwt.sign(
      {
        email: user.email,
        userType: user.userType,
        tier: user.tier,
        role: normalizeRole(user.role),
        sid: sessionToken,
        iat: Math.floor(issuedAtMs / 1000)
      },
      jwtSecret,
      {
        algorithm: "HS256",
        subject: user.id
      }
    );
  }

  function createSessionForUser(user: StoredUser, issuedAtMs: number): Session {
    const sessionToken = crypto.randomUUID();
    // Default mode is not specified; using "cruise" is always legal and does not assume Date access.
    const session: Session = {
      sessionToken,
      userType: user.userType,
      freePlus: deps.freePlus,
      tier: hasPlus(user, issuedAtMs) ? "premium" : "free",
      plusExpiresAtMs: effectivePlusExpiry(user),
      role: normalizeRole(user.role),
      mode: "cruise",
      userId: user.id,
      ageVerified: user.ageVerified === true,
      hybridOptIn: false,
      // Registered sessions are not defined as expiring in the spec; give them a long-lived token for MVP.
      expiresAtMs: issuedAtMs + 1000 * 60 * 60 * 24 * 365
    };
    sessionsByToken.set(sessionToken, session);
    notifyStateChanged();
    return session;
  }

  function createGuestSessionInternal(issuedAtMs: number): Session {
    const sessionToken = crypto.randomUUID();
    const expiresAtMs = issuedAtMs + guestSessionLifetimeMinutes * 60 * 1000;
    const session: Session = {
      sessionToken,
      userType: "guest",
      tier: "free",
      role: "user",
      mode: "cruise",
      ageVerified: false,
      hybridOptIn: false,
      expiresAtMs
    };
    sessionsByToken.set(sessionToken, session);
    notifyStateChanged();
    return session;
  }

  function getSessionInternal(sessionToken: string): Result<Session> {
    if (typeof sessionToken !== "string" || sessionToken.trim() === "") {
      return err("INVALID_SESSION", "Invalid session.");
    }

    const existing = sessionsByToken.get(sessionToken);
    if (!existing) {
      return err("INVALID_SESSION", "Invalid session.");
    }

    const now = nowMs();
    if (now >= existing.expiresAtMs) {
      sessionsByToken.delete(sessionToken);
      notifyStateChanged();
      return err("INVALID_SESSION", "Session expired.");
    }

    if (typeof existing.userId === "string" && existing.userId.trim() !== "") {
      const user = usersById.get(existing.userId);
      if (!user) {
        sessionsByToken.delete(sessionToken);
        notifyStateChanged();
        return err("INVALID_SESSION", "Invalid session.");
      }
      if (deps.emailOnlyVerification && !user.emailVerified) return err("EMAIL_VERIFICATION_REQUIRED", "Verify your email before continuing.");
      const banned = assertNotBanned(user);
      if (!banned.ok) {
        sessionsByToken.delete(sessionToken);
        notifyStateChanged();
        return banned as Result<Session>;
      }
      const tier = hasPlus(user, now) ? "premium" : "free";
      const freePlus = deps.freePlus;
      if (existing.freePlus !== freePlus || existing.tier !== tier || existing.plusExpiresAtMs !== effectivePlusExpiry(user) || normalizeRole(existing.role) !== normalizeRole(user.role)) {
        const refreshed: Session = { ...existing, tier, freePlus, plusExpiresAtMs: effectivePlusExpiry(user), role: normalizeRole(user.role) };
        sessionsByToken.set(sessionToken, refreshed);
        return ok(refreshed);
      }
    }

    return ok(existing);
  }

  const resetRequests = new Map<string, number>();

  function signInUser(user: StoredUser): LoginResult {
    const now = nowMs();
    const session = createSessionForUser(user, now);
    return {
      user: userPublic(user),
      jwt: issueJWTInternal(user, now, session.sessionToken),
      session
    };
  }

  function googleSubjectInUse(subject: string): boolean {
    return [...usersById.values()].some(user => user.googleSubject === subject);
  }

  function registerUser(email: string, password: string, phoneE164: string, promoCode?: string, analyticsConsent?: boolean, marketingConsent?: boolean, acceptedPolicy?: PolicyAcceptance, google?: GoogleIdentity): Result<StoredUser> {
    if (typeof email !== "string" || !isLikelyValidEmail(email)) {
      return err("UNAUTHORIZED_ACTION", "Invalid email.");
    }
    const normalizedPhone = typeof phoneE164 === "string" ? phoneE164.trim() : "";
    if (!google && !deps.emailOnlyVerification && !skipEmailVerification && !isLikelyValidPhoneE164(normalizedPhone)) {
      return err("UNAUTHORIZED_ACTION", "Invalid phone number. Use E.164 format, e.g. +15555551234.");
    }
    if ((google || skipEmailVerification || deps.emailOnlyVerification) && normalizedPhone.length > 0 && !isLikelyValidPhoneE164(normalizedPhone)) {
      return err("UNAUTHORIZED_ACTION", "Invalid phone number. Use E.164 format, e.g. +15555551234.");
    }
    const passwordValid = skipEmailVerification
      ? typeof password === "string" && password.length >= 6
      : isStrongPassword(password);
    if (!passwordValid) {
      return err(
        "UNAUTHORIZED_ACTION",
        skipEmailVerification
          ? "Invalid password. Use at least 6 characters."
          : "Invalid password. Use at least 10 chars with uppercase, lowercase, number, and symbol."
      );
    }

    const normalizedEmail = normalizeEmail(email);
    if (google && (adminEmails.has(normalizedEmail) || googleSubjectInUse(google.subject))) {
      return err("UNAUTHORIZED_ACTION", "This Google account cannot be used to register. Try signing in.");
    }
    if (usersByEmail.has(normalizedEmail)) {
      return err("UNAUTHORIZED_ACTION", "Email already registered.");
    }

    let plusExpiresAtMs: number | undefined;
    const requestedCode = typeof promoCode === "string" ? promoCode.trim().toUpperCase() : "";
    const referralOwner = /^BX-[0-9A-F]{32}$/.test(requestedCode)
      ? [...usersById.values()].find(u => u.plusData?.priorityReferralCode === requestedCode &&
        u.plusData.priorityApprovedAtMs !== undefined && !u.bannedAtMs && u.emailVerified)
      : undefined;
    try { if (!referralOwner) plusExpiresAtMs = launchGrant(promoCode, nowMs()); }
    catch (e) { return err("UNAUTHORIZED_ACTION", (e as Error).message); }
    const salt = crypto.randomBytes(PASSWORD_SALT_BYTES);
    const hash = hashPassword(password, salt);

    const now = nowMs();
    const user: StoredUser = {
      id: crypto.randomUUID(),
      email: normalizedEmail,
      phoneE164: normalizedPhone.length > 0 ? normalizedPhone : null,
      userType: "registered",
      tier: plusExpiresAtMs ? "premium" : "free",
      plusExpiresAtMs,
      plusData: { analyticsConsent: analyticsConsent === true, ...(acceptedPolicy ? { registrationPolicy: { ...acceptedPolicy, acceptedAtMs: now, source: "registration" as const } } : {}), ...(marketingConsent === true ? {
        marketing: { enabled: true, token: crypto.randomBytes(32).toString("hex"),
          history: [{ enabled: true, atMs: now, source: "registration", version: MARKETING_CONSENT_VERSION }] }
      } : {}), ...(referralOwner ? { priorityReferralOwnerId: referralOwner.id } : {}), ...(plusExpiresAtMs ? {redeemedPromoCodes:[normalizePromoCode(promoCode)],providerTutorialPending:!deps.emailOnlyVerification && normalizePromoCode(promoCode)===PROVIDER_LAUNCH_CODE} : {}) },
      role: "user",
      ageVerified: Boolean(google),
      // The standalone server never enables the legacy verification bypass.
      emailVerified: Boolean(google) || (skipEmailVerification && !adminEmails.has(normalizedEmail)),
      ...(google ? { googleSubject: google.subject, emailOwnershipVerifiedAtMs: now } : {}),
      bannedAtMs: null,
      bannedReason: null,
      verificationCodeSaltB64: null,
      verificationCodeHashB64: null,
      verificationCodeExpiresAtMs: null,
      passwordSaltB64: salt.toString("base64"),
      passwordHashB64: hash.toString("base64"),
      createdAtMs: now
    };

    usersByEmail.set(normalizedEmail, user);
    usersById.set(user.id, user);
    persistUsers();
    return ok(user);
  }

  return {
    requestPasswordReset(email) {
      if (typeof email !== "string" || !isLikelyValidEmail(email)) return null;
      const normalized = normalizeEmail(email), now = nowMs();
      const user = usersByEmail.get(normalized);
      if (!user || typeof user.bannedAtMs === "number") return null;
      // The process-local throttle also covers recently consumed links. A
      // persisted outstanding link enforces the same cooldown after reload.
      const durableIssuedAt = (user.passwordResetExpiresAtMs ?? 0) - 900000;
      const last = Math.max(resetRequests.get(normalized) ?? -Infinity, durableIssuedAt);
      if (now - last < 60000) return null;
      resetRequests.set(normalized, now);
      for (const [key, time] of resetRequests) if (now - time > 900000) resetRequests.delete(key);
      const token = crypto.randomBytes(32).toString("hex");
      const next = { ...user, passwordResetTokenHash: crypto.createHash("sha256").update(token).digest("hex"), passwordResetExpiresAtMs: now + 900000 };
      usersByEmail.set(normalized, next); usersById.set(next.id, next); persistUsers(); notifyStateChanged();
      return { email: normalized, token };
    },
    resetPassword(token, password) {
      if (typeof token !== "string" || !/^[a-f0-9]{64}$/i.test(token)) return err("UNAUTHORIZED_ACTION", "Invalid or expired reset link.");
      if (typeof password !== "string" || !isStrongPassword(password)) return err("UNAUTHORIZED_ACTION", "Use at least 10 characters with uppercase, lowercase, number, and symbol.");
      const digest = crypto.createHash("sha256").update(token).digest("hex");
      const user = [...usersById.values()].find(candidate => candidate.passwordResetTokenHash === digest);
      if (!user || !user.passwordResetExpiresAtMs || nowMs() >= user.passwordResetExpiresAtMs || typeof user.bannedAtMs === "number") return err("UNAUTHORIZED_ACTION", "Invalid or expired reset link.");
      const salt = crypto.randomBytes(PASSWORD_SALT_BYTES);
      const next: StoredUser = { ...user, ...(user.plusData?.customerImport?.completed ? { emailVerified: true, emailOwnershipVerifiedAtMs: nowMs() } : {}), passwordSaltB64: salt.toString("base64"), passwordHashB64: hashPassword(password, salt).toString("base64"), passwordResetTokenHash: undefined, passwordResetExpiresAtMs: undefined };
      const previousSessions = [...sessionsByToken.entries()];
      usersByEmail.set(next.email, next); usersById.set(next.id, next);
      for (const [key, session] of previousSessions) if (session.userId === user.id) sessionsByToken.delete(key);
      try {
        persistUsers();
      } catch {
        usersByEmail.set(user.email, user); usersById.set(user.id, user);
        sessionsByToken.clear();
        for (const [key, session] of previousSessions) sessionsByToken.set(key, session);
        return err("STORAGE_ERROR", "Unable to save account changes. Please retry.");
      }
      notifyStateChanged(); return ok(undefined);
    },
    createGuestSession(): Result<GuestSessionResult> {
      const session = createGuestSessionInternal(nowMs());
      return ok({ session });
    },

    register(email, password, phoneE164, promoCode, analyticsConsent, marketingConsent, acceptedPolicy) {
      const result = registerUser(email, password, phoneE164, promoCode, analyticsConsent, marketingConsent, acceptedPolicy);
      if (!result.ok) return result;
      const user = result.value;
      const delivery = !user.emailVerified ? setVerificationCode(user, user.createdAtMs) : undefined;
      notifyStateChanged();
      return ok({ email: user.email, verificationRequired: true, ...(delivery ? { delivery } : {}) });
    },

    registerWithGoogle(identity, age, phoneE164, promoCode, analyticsConsent, marketingConsent, acceptedPolicy) {
      if (!Number.isInteger(age) || age < 18 || age > 120) {
        return err("AGE_GATE_REQUIRED", "Declare an age between 18 and 120 to register.");
      }
      const password = crypto.randomBytes(32).toString("hex") + "Aa1!";
      const result = registerUser(identity.email, password, phoneE164, promoCode, analyticsConsent, marketingConsent, acceptedPolicy, identity);
      if (!result.ok) return result;
      return ok(signInUser(result.value));
    },

    verifyEmail(email: string, code: string): Result<VerifyEmailResult> {
      if (typeof email !== "string" || typeof code !== "string") {
        return err("UNAUTHORIZED_ACTION", "Invalid verification request.");
      }
      const normalizedEmail = normalizeEmail(email);
      const user = usersByEmail.get(normalizedEmail);
      if (!user) {
        return err("INVALID_VERIFICATION_CODE", "Invalid or expired verification code.");
      }
      const banned = assertNotBanned(user);
      if (!banned.ok) return banned as Result<VerifyEmailResult>;
      if (user.emailVerified) return err("INVALID_VERIFICATION_CODE", "Invalid or expired verification code. Sign in with your password.");
      if (
        typeof user.verificationCodeSaltB64 !== "string" ||
        typeof user.verificationCodeHashB64 !== "string" ||
        typeof user.verificationCodeExpiresAtMs !== "number"
      ) {
        return err("INVALID_VERIFICATION_CODE", "Invalid or expired verification code.");
      }
      if (nowMs() >= user.verificationCodeExpiresAtMs) {
        return err("INVALID_VERIFICATION_CODE", "Invalid or expired verification code.");
      }

      const time = nowMs();
      const windowStart = user.verificationAttemptStartedAtMs ?? time;
      const activeWindow = time - windowStart < 900000;
      const count = activeWindow ? user.verificationAttemptCount ?? 0 : 0;
      if (count >= 5) return err("RATE_LIMITED", "Too many verification attempts. Wait 15 minutes before requesting another code.");
      const salt = Buffer.from(user.verificationCodeSaltB64, "base64");
      const expectedHash = Buffer.from(user.verificationCodeHashB64, "base64");
      const actualHash = hashPassword(code.trim(), salt);
      if (!safeEqual(expectedHash, actualHash)) {
        const attempted = { ...user, verificationAttemptCount: count + 1,
          verificationAttemptStartedAtMs: activeWindow ? windowStart : time };
        usersById.set(user.id, attempted);
        usersByEmail.set(user.email, attempted);
        persistUsers();
        notifyStateChanged();
        return err("INVALID_VERIFICATION_CODE", "Invalid or expired verification code.");
      }

      const wasAdmin = normalizeRole(user.role) === "admin";
      const verifiedUser: StoredUser = {
        ...user,
        emailVerified: true,
        emailOwnershipVerifiedAtMs: time,
        verificationAttemptCount: 0,
        role: adminEmails.has(user.email) ? "admin" : normalizeRole(user.role),
        verificationCodeSaltB64: null,
        verificationCodeHashB64: null,
        verificationCodeExpiresAtMs: null
      };
      usersByEmail.set(verifiedUser.email, verifiedUser);
      usersById.set(verifiedUser.id, verifiedUser);
      persistUsers();

      // Promotion invalidates every session issued before the administrator
      // verification. The freshly issued session below is the only session
      // that may carry the new role.
      if (!wasAdmin && verifiedUser.role === "admin") {
        for (const [token, session] of sessionsByToken) {
          if (session.userId === verifiedUser.id) sessionsByToken.delete(token);
        }
      }

      const now = nowMs();
      const session = createSessionForUser(verifiedUser, now);
      const token = issueJWTInternal(verifiedUser, now, session.sessionToken);
      return ok({
        user: userPublic(verifiedUser),
        jwt: token,
        session
      });
    },

    resendVerificationCode(email: string): Result<RegisterResult> {
      if (typeof email !== "string" || !isLikelyValidEmail(email)) {
        return err("UNAUTHORIZED_ACTION", "Invalid email.");
      }
      const normalizedEmail = normalizeEmail(email);
      const user = usersByEmail.get(normalizedEmail);
      if (!user) {
        return err("UNAUTHORIZED_ACTION", "Email not registered.");
      }
      if (user.emailVerified) {
        return err("UNAUTHORIZED_ACTION", "Email already verified.");
      }
      if (typeof user.verificationLastSentAtMs === "number" && nowMs() - user.verificationLastSentAtMs < 60000) return err("RATE_LIMITED", "Wait one minute before requesting another code.");
      const delivery = setVerificationCode(user, nowMs());
      notifyStateChanged();
      return ok({ email: normalizedEmail, verificationRequired: true, ...(delivery ? { delivery } : {}) });
    },

    login(email: string, password: string): Result<VerifyEmailResult> {
      if (typeof email !== "string" || typeof password !== "string") {
        return err("UNAUTHORIZED_ACTION", "Invalid credentials.");
      }
      const normalizedEmail = normalizeEmail(email);
      const user = usersByEmail.get(normalizedEmail);
      if (!user) {
        return err("UNAUTHORIZED_ACTION", "Invalid credentials.");
      }
      const currentUser = user;

      const salt = Buffer.from(currentUser.passwordSaltB64, "base64");
      const expectedHash = Buffer.from(currentUser.passwordHashB64, "base64");
      const actualHash = hashPassword(password, salt);

      if (!safeEqual(expectedHash, actualHash)) {
        return err("UNAUTHORIZED_ACTION", "Invalid credentials.");
      }
      const banned = assertNotBanned(currentUser);
      if (!banned.ok) return banned as Result<VerifyEmailResult>;
      if (adminEmails.has(currentUser.email) && currentUser.role !== "admin") {
        if (!currentUser.verificationLastSentAtMs || nowMs() - currentUser.verificationLastSentAtMs >= 60000) {
          setVerificationCode({ ...currentUser, emailVerified: false }, nowMs());
          notifyStateChanged();
        }
        return err("EMAIL_VERIFICATION_REQUIRED", "Email verification required before administrator access.", { email: currentUser.email });
      }
      let loginUser = currentUser;
      if (!currentUser.emailVerified) {
        if (!skipEmailVerification || currentUser.role === "admin" || adminEmails.has(currentUser.email)) {
          if (!currentUser.verificationLastSentAtMs || nowMs() - currentUser.verificationLastSentAtMs >= 60000) {
            setVerificationCode(currentUser, nowMs());
            notifyStateChanged();
          }
          return err("EMAIL_VERIFICATION_REQUIRED", adminEmails.has(currentUser.email) ? "Email verification required before administrator access." : "Email verification required before login.", {
            email: currentUser.email,
            phoneE164: currentUser.phoneE164
          });
        }
        const autoVerifiedUser: StoredUser = {
          ...currentUser,
          emailVerified: true,
          verificationCodeSaltB64: null,
          verificationCodeHashB64: null,
          verificationCodeExpiresAtMs: null
        };
        usersByEmail.set(autoVerifiedUser.email, autoVerifiedUser);
        usersById.set(autoVerifiedUser.id, autoVerifiedUser);
        persistUsers();
        loginUser = autoVerifiedUser;
      }

      return ok(signInUser(loginUser));
    },

    loginWithGoogle({ email, subject }) {
      const user = usersByEmail.get(normalizeEmail(email));
      if (!user?.emailVerified || user.role === "admin" || adminEmails.has(user.email)) {
        return err("UNAUTHORIZED_ACTION", "Use Google with a verified Badehaus X account, or sign in with your password.");
      }
      const banned = assertNotBanned(user);
      if (!banned.ok) return banned;
      if (user.googleSubject === subject) return ok(signInUser(user));
      if (user.googleSubject || googleSubjectInUse(subject)) {
        return err("UNAUTHORIZED_ACTION", "Use the Google account linked to your Badehaus X account.");
      }
      return err("UNAUTHORIZED_ACTION", "Sign in with your password before linking a Google account.");
    },
    linkGoogle(userId, { email, subject }) {
      const user = usersById.get(userId);
      if (!user || normalizeEmail(email) !== user.email || !user.emailVerified) {
        return err("UNAUTHORIZED_ACTION", "The Google account email must match your verified Badehaus X account.");
      }
      const banned = assertNotBanned(user);
      if (!banned.ok) return banned;
      if (user.role === "admin" || adminEmails.has(user.email)) {
        return err("UNAUTHORIZED_ACTION", "Administrator accounts must use password sign-in.");
      }
      if (user.googleSubject === subject) return ok(signInUser(user));
      if (user.googleSubject || googleSubjectInUse(subject)) {
        return err("UNAUTHORIZED_ACTION", "Use the Google account linked to your Badehaus X account.");
      }
      const linkedUser = { ...user, googleSubject: subject };
      usersById.set(user.id, linkedUser);
      usersByEmail.set(user.email, linkedUser);
      persistUsers();
      return ok(signInUser(linkedUser));
    },

    resolveJWT(token) {
      try {
        const claims = jwt.verify(token, jwtSecret, { algorithms: ["HS256"], clockTimestamp: Math.floor(nowMs() / 1000) });
        if (typeof claims !== "object" || typeof claims.sid !== "string") return err("INVALID_SESSION", "Invalid credentials.");
        const session = getSessionInternal(claims.sid);
        if (!session.ok || session.value.userId !== claims.sub) return err("INVALID_SESSION", "Invalid credentials.");
        return session;
      } catch { return err("INVALID_SESSION", "Invalid credentials."); }
    },
    issueJWT(user: Pick<StoredUser, "id" | "email" | "userType" | "tier" | "role">): Result<string> {
      if (
        typeof user !== "object" ||
        user === null ||
        typeof user.id !== "string" ||
        user.id.trim() === "" ||
        typeof user.email !== "string" ||
        !isLikelyValidEmail(user.email) ||
        (user.userType !== "registered" && user.userType !== "subscriber") ||
        (user.tier !== "free" && user.tier !== "premium") ||
        (user.role !== undefined && user.role !== "user" && user.role !== "admin")
      ) {
        return err("UNAUTHORIZED_ACTION", "Invalid user.");
      }
      return ok(issueJWTInternal({ ...user, email: normalizeEmail(user.email), role: normalizeRole(user.role) }, nowMs()));
    },

    getSession(sessionToken: string): Result<Session> {
      return getSessionInternal(sessionToken);
    },

    verifyAge(sessionToken: string, ageYears: number): Result<Session> {
      const sessionResult = getSessionInternal(sessionToken);
      if (!sessionResult.ok) return sessionResult;

      if (!Number.isInteger(ageYears) || ageYears > 120) {
        return err("UNAUTHORIZED_ACTION", "Invalid age.");
      }
      if (ageYears < 18) {
        return err("AGE_GATE_REQUIRED", "You must be 18 or older to use Badehaus X.", { minimumAge: 18 });
      }

      const existing = sessionResult.value;
      const updated: Session = { ...existing, ageVerified: true };
      sessionsByToken.set(existing.sessionToken, updated);
      if ((existing.userType === "registered" || existing.userType === "subscriber") && typeof existing.userId === "string") {
        const user = usersById.get(existing.userId);
        if (user && user.ageVerified !== true) {
          const ageVerifiedUser: StoredUser = { ...user, ageVerified: true };
          usersById.set(ageVerifiedUser.id, ageVerifiedUser);
          usersByEmail.set(ageVerifiedUser.email, ageVerifiedUser);
          persistUsers();
        }
      }
      notifyStateChanged();
      return ok(updated);
    },

    setHybridOptIn(sessionToken: string, optIn: boolean): Result<Session> {
      const sessionResult = getSessionInternal(sessionToken);
      if (!sessionResult.ok) return sessionResult;

      const existing = sessionResult.value;
      if (existing.userType === "guest") {
        return err("ANONYMOUS_FORBIDDEN", "Anonymous users cannot enable Hybrid Mode.");
      }
      if (existing.ageVerified !== true) {
        return err("AGE_GATE_REQUIRED", "You must be 18 or older to use Badehaus X.", { minimumAge: 18 });
      }

      const updated: Session = { ...existing, hybridOptIn: optIn === true };
      sessionsByToken.set(existing.sessionToken, updated);
      notifyStateChanged();
      return ok(updated);
    },

    setMode(sessionToken: string, mode: Mode): Result<Session> {
      const sessionResult = getSessionInternal(sessionToken);
      if (!sessionResult.ok) return sessionResult;

      const existing = sessionResult.value;
      const check = modeService.setMode(
        {
          sessionId: existing.sessionToken,
          userType: existing.userType,
          mode: existing.mode,
          ageVerified: existing.ageVerified,
          hybridOptIn: existing.hybridOptIn
        },
        mode
      );
      if (!check.ok) {
        // Pass through the binding error contract from modeService.
        return { ok: false, error: check.error };
      }

      const updated: Session = { ...existing, mode: check.session.mode };
      sessionsByToken.set(existing.sessionToken, updated);
      notifyStateChanged();
      return ok(updated);
    },

    listRegisteredUserIds(): ReadonlyArray<string> {
      return Array.from(usersById.values())
        .filter((u) => (u.userType === "registered" || u.userType === "subscriber") && u.emailVerified === true)
        .map((u) => u.id);
    },

    listUsers(): ReadonlyArray<Pick<StoredUser, "id" | "email" | "userType" | "tier" | "role" | "ageVerified" | "emailVerified" | "bannedAtMs" | "bannedReason" | "createdAtMs">> {
      return Array.from(usersById.values())
        .sort((a, b) => b.createdAtMs - a.createdAtMs)
        .map((u) => ({
          id: u.id,
          email: u.email,
          userType: u.userType,
          tier: u.tier,
          role: normalizeRole(u.role),
          ageVerified: u.ageVerified,
          emailVerified: u.emailVerified,
          bannedAtMs: typeof u.bannedAtMs === "number" ? u.bannedAtMs : null,
          bannedReason: typeof u.bannedReason === "string" ? u.bannedReason : null,
          createdAtMs: u.createdAtMs
        }));
    },

    banUser(userId: unknown, reason: unknown): Result<Pick<StoredUser, "id" | "bannedAtMs" | "bannedReason">> {
      if (typeof userId !== "string" || userId.trim() === "") {
        return err("UNAUTHORIZED_ACTION", "Invalid user id.");
      }
      const user = usersById.get(userId.trim());
      if (!user) return err("USER_NOT_FOUND", "User not found.");
      const reasonText = typeof reason === "string" ? reason.trim().slice(0, 500) : "";
      const updated: StoredUser = {
        ...user,
        bannedAtMs: nowMs(),
        bannedReason: reasonText.length > 0 ? reasonText : null
      };
      usersById.set(updated.id, updated);
      usersByEmail.set(updated.email, updated);
      for (const [token, session] of sessionsByToken.entries()) {
        if (session.userId === updated.id) {
          sessionsByToken.delete(token);
        }
      }
      persistUsers();
      notifyStateChanged();
      return ok({
        id: updated.id,
        bannedAtMs: updated.bannedAtMs ?? null,
        bannedReason: updated.bannedReason ?? null
      });
    },

    eraseUser(userId) {
      const user = usersById.get(userId);
      if (user) usersByEmail.delete(user.email);
      usersById.delete(userId);
      for (const [token, session] of sessionsByToken) if (session.userId === userId) sessionsByToken.delete(token);
      for (const peer of usersById.values()) {
        const data = peer.plusData;
        if (!data || (!data.albumRequests?.includes(userId) && !data.albumSharedWith?.includes(userId) &&
            !data.pinnedKeys?.includes(`user:${userId}`))) continue;
        const nextData = {
          ...data,
          albumRequests: data.albumRequests?.filter(id => id !== userId),
          albumSharedWith: data.albumSharedWith?.filter(id => id !== userId),
          pinnedKeys: data.pinnedKeys?.filter(key => key !== `user:${userId}`)
        };
        const updated = { ...peer, plusData: nextData };
        usersById.set(peer.id, updated);
        usersByEmail.set(peer.email, updated);
      }
      persistUsers();
      notifyStateChanged(userId);
    },

    unbanUser(userId: unknown): Result<Pick<StoredUser, "id" | "bannedAtMs" | "bannedReason">> {
      if (typeof userId !== "string" || userId.trim() === "") {
        return err("UNAUTHORIZED_ACTION", "Invalid user id.");
      }
      const user = usersById.get(userId.trim());
      if (!user) return err("USER_NOT_FOUND", "User not found.");
      const updated: StoredUser = {
        ...user,
        bannedAtMs: null,
        bannedReason: null
      };
      usersById.set(updated.id, updated);
      usersByEmail.set(updated.email, updated);
      persistUsers();
      notifyStateChanged();
      return ok({
        id: updated.id,
        bannedAtMs: updated.bannedAtMs,
        bannedReason: updated.bannedReason
      });
    },

    adminCreateUser(email: string, password: string, phoneE164: string | null, userType: UserType, tier: SubscriptionTier, role: UserRole, provisioning?: { createdAtMs?: number; data?: PlusData; requireEmailVerification?: true }): Result<StoredUser> {
      if (userType !== "registered" && userType !== "subscriber") return err("UNAUTHORIZED_ACTION", "A stored account must be registered or subscribed.");
      if ((role !== "admin" && role !== "user") || (tier !== "free" && tier !== "premium")) {
        return err("UNAUTHORIZED_ACTION", "Invalid account role or tier.");
      }
      if (typeof email !== "string" || !isLikelyValidEmail(email)) {
        return err("UNAUTHORIZED_ACTION", "Invalid email.");
      }
      const normalizedPhone = typeof phoneE164 === "string" ? phoneE164.trim() : "";
      if (normalizedPhone.length > 0 && !isLikelyValidPhoneE164(normalizedPhone)) {
        return err("UNAUTHORIZED_ACTION", "Invalid phone number. Use E.164 format, e.g. +15555551234.");
      }
      const passwordValid = typeof password === "string" && password.length >= 6;
      if (!passwordValid) {
        return err("UNAUTHORIZED_ACTION", "Invalid password. Use at least 6 characters.");
      }

      const normalizedEmail = normalizeEmail(email);
      if (usersByEmail.has(normalizedEmail)) {
        return err("UNAUTHORIZED_ACTION", "Email already registered.");
      }

      const salt = crypto.randomBytes(PASSWORD_SALT_BYTES);
      const hash = hashPassword(password, salt);

      const now = nowMs();
      const user: StoredUser = {
        id: crypto.randomUUID(),
        email: normalizedEmail,
        phoneE164: normalizedPhone.length > 0 ? normalizedPhone : null,
        userType,
        tier,
        role,
        ageVerified: true, // Admin-created users are auto age-verified
        emailVerified: !provisioning,
        plusData: provisioning?.data,
        bannedAtMs: null,
        bannedReason: null,
        verificationCodeSaltB64: null,
        verificationCodeHashB64: null,
        verificationCodeExpiresAtMs: null,
        passwordSaltB64: salt.toString("base64"),
        passwordHashB64: hash.toString("base64"),
        createdAtMs: provisioning?.createdAtMs ?? now
      };

      usersByEmail.set(normalizedEmail, user);
      usersById.set(user.id, user);
      persistUsers();
      notifyStateChanged();
      return ok(user);
    },

    getUser(userId: string) { return usersById.get(userId); },
    updatePlus(userId, update) {
      const user = usersById.get(userId);
      if (!user) return err("USER_NOT_FOUND", "Account not found.");
      const next: StoredUser = { ...user, ...update };
      usersById.set(userId, next); usersByEmail.set(next.email, next);
      persistUsers(); notifyStateChanged();
      return ok(next);
    },
    pruneExpiredSessions() {
      const now = nowMs();
      let changed = false;
      for (const [token, session] of sessionsByToken) {
        if (session.expiresAtMs > now) continue;
        sessionsByToken.delete(token);
        changed = true;
      }
      if (changed) notifyStateChanged();
    },
    persistLocalUsers: persistUsers,
    replaceState(state) {
      usersByEmail.clear();
      usersById.clear();
      sessionsByToken.clear();
      hydrateInitialState(state);
    },
    snapshotState(): AuthStateSnapshot {
      return snapshotStateInternal();
    }
  };
}
