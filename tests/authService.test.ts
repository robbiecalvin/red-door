import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";

import { createAuthService } from "../backend/src/services/authService";

function tempStorePath(): string {
  return path.join(os.tmpdir(), `reddoor-auth-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
}

describe("authService", () => {
  it("Given an empty jwtSecret When creating the auth service Then it throws deterministically", () => {
    expect(() => createAuthService({ jwtSecret: "" })).toThrow("AuthService requires a non-empty jwtSecret.");
  });

  it("Given an invalid guest session lifetime When creating the auth service Then it throws deterministically", () => {
    expect(() => createAuthService({ jwtSecret: "test_secret", guestSessionLifetimeMinutes: 0 })).toThrow(
      "AuthService requires a positive guestSessionLifetimeMinutes."
    );
  });

  it("Given an invalid verification code ttl When creating the auth service Then it throws deterministically", () => {
    expect(() => createAuthService({ jwtSecret: "test_secret", verificationCodeTtlMinutes: 0 })).toThrow(
      "AuthService requires a positive verificationCodeTtlMinutes."
    );
  });

  it("Given an invalid persisted auth store format When creating the auth service Then it throws deterministically", () => {
    const store = tempStorePath();
    fs.mkdirSync(path.dirname(store), { recursive: true });
    fs.writeFileSync(store, JSON.stringify({ version: 2, users: [] }), "utf8");
    expect(() => createAuthService({ jwtSecret: "test_secret", userStoreFilePath: store })).toThrow("Invalid auth user store format.");
  });

  it("Given an invalid verification code generator When register is called Then it throws deterministically", () => {
    const svc = createAuthService({
      jwtSecret: "test_secret",
      userStoreFilePath: tempStorePath(),
      verificationCodeGenerator: () => "abc"
    });
    expect(() => svc.register("user@example.com", "StrongPass1!", "+15555551234")).toThrow("Verification code generator must return a 6-digit code.");
  });

  it("Given no existing user When register is called Then it requires email verification and does not create a session yet", () => {
    const sent: Array<{ destination: string; code: string }> = [];
    const svc = createAuthService({
      jwtSecret: "test_secret",
      userStoreFilePath: tempStorePath(),
      onVerificationCodeIssued: (destination, code) => sent.push({ destination, code })
    });

    const result = svc.register("User@Example.com", "StrongPass1!", "+15555551234");

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.value).toEqual({ email: "user@example.com", verificationRequired: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.destination).toBe("+15555551234");
    expect(sent[0]?.code).toMatch(/^\d{6}$/);
  });

  it("Given an existing user When register is called with the same email Then it rejects deterministically with UNAUTHORIZED_ACTION", () => {
    const svc = createAuthService({ jwtSecret: "test_secret", userStoreFilePath: tempStorePath() });

    const first = svc.register("user@example.com", "StrongPass1!", "+15555551234");
    expect(first.ok).toBe(true);

    const second = svc.register("USER@example.com", "StrongPass1!", "+15555551234");
    expect(second.ok).toBe(false);
    if (second.ok) throw new Error("unreachable");

    expect(second.error).toEqual({
      code: "UNAUTHORIZED_ACTION",
      message: "Email already registered."
    });
  });

  it("Given an invalid email When register is called Then it rejects deterministically with UNAUTHORIZED_ACTION", () => {
    const svc = createAuthService({ jwtSecret: "test_secret", userStoreFilePath: tempStorePath() });

    const result = svc.register("not-an-email", "StrongPass1!", "+15555551234");

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.error).toEqual({
      code: "UNAUTHORIZED_ACTION",
      message: "Invalid email."
    });
  });

  it("Given a weak password When register is called Then it rejects deterministically with UNAUTHORIZED_ACTION", () => {
    const svc = createAuthService({ jwtSecret: "test_secret", userStoreFilePath: tempStorePath() });

    const result = svc.register("user@example.com", "short", "+15555551234");

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.error).toEqual({
      code: "UNAUTHORIZED_ACTION",
      message: "Invalid password. Use at least 10 chars with uppercase, lowercase, number, and symbol."
    });
  });

  it("Given an unverified account When login is called Then it rejects with EMAIL_VERIFICATION_REQUIRED", () => {
    const sent: Array<{ destination: string; code: string }> = [];
    const svc = createAuthService({
      jwtSecret: "test_secret",
      userStoreFilePath: tempStorePath(),
      onVerificationCodeIssued: (destination, code) => sent.push({ destination, code })
    });

    const reg = svc.register("user@example.com", "StrongPass1!", "+15555551234");
    expect(reg.ok).toBe(true);

    const login = svc.login("user@example.com", "StrongPass1!");

    expect(login.ok).toBe(false);
    if (login.ok) throw new Error("unreachable");
    expect(login.error).toEqual({
      code: "EMAIL_VERIFICATION_REQUIRED",
      message: "Email verification required before login.",
      context: { email: "user@example.com", phoneE164: "+15555551234" }
    });
    expect(sent).toHaveLength(1);
  });

  it("Given an issued code When verifyEmail is called with a valid code Then it verifies and returns JWT + session", () => {
    const sent: Array<{ destination: string; code: string }> = [];
    const svc = createAuthService({
      jwtSecret: "test_secret",
      userStoreFilePath: tempStorePath(),
      onVerificationCodeIssued: (destination, code) => sent.push({ destination, code })
    });

    const reg = svc.register("user@example.com", "StrongPass1!", "+15555551234");
    expect(reg.ok).toBe(true);

    const code = sent[sent.length - 1]?.code;
    expect(typeof code).toBe("string");

    const verified = svc.verifyEmail("user@example.com", code as string);
    expect(verified.ok).toBe(true);
    if (!verified.ok) throw new Error("unreachable");
    expect(verified.value.user.email).toBe("user@example.com");
    expect(typeof verified.value.jwt).toBe("string");
    expect(verified.value.session.userType).toBe("registered");
    expect(verified.value.session.mode).toBe("cruise");
  });

  it("Given an issued code When verifyEmail is called with an invalid code Then it rejects with INVALID_VERIFICATION_CODE", () => {
    const sent: Array<{ destination: string; code: string }> = [];
    const svc = createAuthService({
      jwtSecret: "test_secret",
      userStoreFilePath: tempStorePath(),
      onVerificationCodeIssued: (destination, code) => sent.push({ destination, code })
    });

    const reg = svc.register("user@example.com", "StrongPass1!", "+15555551234");
    expect(reg.ok).toBe(true);

    const verified = svc.verifyEmail("user@example.com", "999999");
    expect(verified.ok).toBe(false);
    if (verified.ok) throw new Error("unreachable");
    expect(verified.error).toEqual({
      code: "INVALID_VERIFICATION_CODE",
      message: "Invalid or expired verification code."
    });
  });

  it("Given a non-string verification request When verifyEmail is called Then it rejects with UNAUTHORIZED_ACTION", () => {
    const svc = createAuthService({ jwtSecret: "test_secret", userStoreFilePath: tempStorePath() });
    const res = svc.verifyEmail(123 as unknown as string, null as unknown as string);
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.error).toEqual({ code: "UNAUTHORIZED_ACTION", message: "Invalid verification request." });
  });

  it("Given a verified user When verifyEmail is called again without a password Then rejects session issuance", () => {
    const sent: Array<{ destination: string; code: string }> = [];
    const svc = createAuthService({
      jwtSecret: "test_secret",
      userStoreFilePath: tempStorePath(),
      onVerificationCodeIssued: (destination, code) => sent.push({ destination, code })
    });
    const reg = svc.register("user@example.com", "StrongPass1!", "+15555551234");
    expect(reg.ok).toBe(true);
    const first = svc.verifyEmail("user@example.com", sent[0]?.code ?? "");
    expect(first.ok).toBe(true);
    const second = svc.verifyEmail("user@example.com", "000000");
    expect(second.ok).toBe(false);
    if (second.ok) throw new Error("unreachable");
    expect(second.error.code).toBe("INVALID_VERIFICATION_CODE");
    expect(svc.snapshotState().sessions).toHaveLength(1);
  });

  it("Given an unverified user with no code fields in store When verifyEmail is called Then it rejects with INVALID_VERIFICATION_CODE", () => {
    const store = tempStorePath();
    const svcA = createAuthService({ jwtSecret: "test_secret", userStoreFilePath: store });
    const reg = svcA.register("user@example.com", "StrongPass1!", "+15555551234");
    expect(reg.ok).toBe(true);
    const raw = JSON.parse(fs.readFileSync(store, "utf8")) as { version: number; users: Array<Record<string, unknown>> };
    raw.users[0].verificationCodeSaltB64 = null;
    raw.users[0].verificationCodeHashB64 = null;
    raw.users[0].verificationCodeExpiresAtMs = null;
    fs.writeFileSync(store, JSON.stringify(raw), "utf8");
    const svcB = createAuthService({ jwtSecret: "test_secret", userStoreFilePath: store });
    const verify = svcB.verifyEmail("user@example.com", "123456");
    expect(verify.ok).toBe(false);
    if (verify.ok) throw new Error("unreachable");
    expect(verify.error).toEqual({ code: "INVALID_VERIFICATION_CODE", message: "Invalid or expired verification code." });
  });

  it("Given an issued code that has expired When verifyEmail is called Then it rejects with INVALID_VERIFICATION_CODE", () => {
    const sent: Array<{ destination: string; code: string }> = [];
    const start = 1_700_000_000_000;
    let now = start;
    const svc = createAuthService({
      jwtSecret: "test_secret",
      userStoreFilePath: tempStorePath(),
      nowMs: () => now,
      verificationCodeTtlMinutes: 1,
      onVerificationCodeIssued: (destination, code) => sent.push({ destination, code })
    });

    const reg = svc.register("user@example.com", "StrongPass1!", "+15555551234");
    expect(reg.ok).toBe(true);

    now = start + 61_000;
    const verified = svc.verifyEmail("user@example.com", sent[0]?.code ?? "");
    expect(verified.ok).toBe(false);
    if (verified.ok) throw new Error("unreachable");
    expect(verified.error).toEqual({
      code: "INVALID_VERIFICATION_CODE",
      message: "Invalid or expired verification code."
    });
  });

  it("Given a verified user When login is called with correct credentials Then it returns a JWT and a session", () => {
    const sent: Array<{ destination: string; code: string }> = [];
    const svc = createAuthService({
      jwtSecret: "test_secret",
      userStoreFilePath: tempStorePath(),
      onVerificationCodeIssued: (destination, code) => sent.push({ destination, code })
    });

    const reg = svc.register("user@example.com", "StrongPass1!", "+15555551234");
    expect(reg.ok).toBe(true);

    const verified = svc.verifyEmail("user@example.com", sent[0]?.code ?? "");
    expect(verified.ok).toBe(true);

    const login = svc.login("user@example.com", "StrongPass1!");
    expect(login.ok).toBe(true);
    if (!login.ok) throw new Error("unreachable");
    expect(login.value.user.email).toBe("user@example.com");
    expect(typeof login.value.jwt).toBe("string");
    expect(login.value.session.userType).toBe("registered");
  });

  it("Given an existing user When login is called with a wrong password Then it rejects deterministically with UNAUTHORIZED_ACTION", () => {
    const sent: Array<{ destination: string; code: string }> = [];
    const svc = createAuthService({
      jwtSecret: "test_secret",
      userStoreFilePath: tempStorePath(),
      onVerificationCodeIssued: (destination, code) => sent.push({ destination, code })
    });
    const reg = svc.register("user@example.com", "StrongPass1!", "+15555551234");
    expect(reg.ok).toBe(true);
    const verified = svc.verifyEmail("user@example.com", sent[0]?.code ?? "");
    expect(verified.ok).toBe(true);

    const login = svc.login("user@example.com", "wrongpassword");

    expect(login.ok).toBe(false);
    if (login.ok) throw new Error("unreachable");
    expect(login.error).toEqual({
      code: "UNAUTHORIZED_ACTION",
      message: "Invalid credentials."
    });
  });

  it("Given no existing user When login is called Then it rejects deterministically with UNAUTHORIZED_ACTION", () => {
    const svc = createAuthService({ jwtSecret: "test_secret", userStoreFilePath: tempStorePath() });

    const login = svc.login("user@example.com", "StrongPass1!");

    expect(login.ok).toBe(false);
    if (login.ok) throw new Error("unreachable");
    expect(login.error).toEqual({
      code: "UNAUTHORIZED_ACTION",
      message: "Invalid credentials."
    });
  });

  it("Given non-string inputs When login is called Then it rejects deterministically with UNAUTHORIZED_ACTION", () => {
    const svc = createAuthService({ jwtSecret: "test_secret", userStoreFilePath: tempStorePath() });

    const login = svc.login(123 as unknown as string, null as unknown as string);

    expect(login.ok).toBe(false);
    if (login.ok) throw new Error("unreachable");
    expect(login.error).toEqual({
      code: "UNAUTHORIZED_ACTION",
      message: "Invalid credentials."
    });
  });

  it("Given a persisted user store When a new service instance is created Then login works with previously registered credentials", () => {
    const store = tempStorePath();
    const sent: Array<{ destination: string; code: string }> = [];

    const svcA = createAuthService({
      jwtSecret: "test_secret",
      userStoreFilePath: store,
      onVerificationCodeIssued: (destination, code) => sent.push({ destination, code })
    });
    const reg = svcA.register("user@example.com", "StrongPass1!", "+15555551234");
    expect(reg.ok).toBe(true);
    const verified = svcA.verifyEmail("user@example.com", sent[0]?.code ?? "");
    expect(verified.ok).toBe(true);

    const svcB = createAuthService({
      jwtSecret: "test_secret",
      userStoreFilePath: store,
      onVerificationCodeIssued: () => undefined
    });

    const login = svcB.login("user@example.com", "StrongPass1!");
    expect(login.ok).toBe(true);
  });

  it("Given a request for a guest session When createGuestSession is called Then it issues an expiring guest session in Cruise mode", () => {
    const start = 1_700_000_000_000;
    let now = start;
    const svc = createAuthService({
      jwtSecret: "test_secret",
      nowMs: () => now,
      guestSessionLifetimeMinutes: 120,
      userStoreFilePath: tempStorePath()
    });

    const guest = svc.createGuestSession();

    expect(guest.ok).toBe(true);
    if (!guest.ok) throw new Error("unreachable");
    expect(guest.value.session.userType).toBe("guest");
    expect(guest.value.session.tier).toBe("free");
    expect(guest.value.session.mode).toBe("cruise");
    expect(guest.value.session.ageVerified).toBe(false);
    expect(guest.value.session.hybridOptIn).toBe(false);
    expect(guest.value.session.expiresAtMs).toBe(start + 120 * 60 * 1000);

    const fetched = svc.getSession(guest.value.session.sessionToken);
    expect(fetched.ok).toBe(true);

    now = start + 120 * 60 * 1000;
    const expired = svc.getSession(guest.value.session.sessionToken);
    expect(expired.ok).toBe(false);
    if (expired.ok) throw new Error("unreachable");
    expect(expired.error).toEqual({
      code: "INVALID_SESSION",
      message: "Session expired."
    });
  });

  it("Given an empty session token When getSession is called Then it rejects deterministically with INVALID_SESSION", () => {
    const svc = createAuthService({ jwtSecret: "test_secret", userStoreFilePath: tempStorePath() });

    const result = svc.getSession("");

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.error).toEqual({
      code: "INVALID_SESSION",
      message: "Invalid session."
    });
  });

  it("Given an unknown session token When getSession is called Then it rejects deterministically with INVALID_SESSION", () => {
    const svc = createAuthService({ jwtSecret: "test_secret", userStoreFilePath: tempStorePath() });

    const result = svc.getSession("not-a-real-token");

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.error).toEqual({
      code: "INVALID_SESSION",
      message: "Invalid session."
    });
  });

  it("Given an invalid user object When issueJWT is called Then it rejects deterministically with UNAUTHORIZED_ACTION", () => {
    const svc = createAuthService({ jwtSecret: "test_secret", userStoreFilePath: tempStorePath() });

    const result = svc.issueJWT({
      id: "",
      email: "user@example.com",
      userType: "registered",
      tier: "free"
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.error).toEqual({
      code: "UNAUTHORIZED_ACTION",
      message: "Invalid user."
    });
  });

  it("Given a valid user object When issueJWT is called Then it returns a signed JWT string", () => {
    const svc = createAuthService({ jwtSecret: "test_secret", userStoreFilePath: tempStorePath() });

    const token = svc.issueJWT({
      id: "u_1",
      email: "user@example.com",
      userType: "registered",
      tier: "free"
    });

    expect(token.ok).toBe(true);
    if (!token.ok) throw new Error("unreachable");
    expect(typeof token.value).toBe("string");
    expect(token.value.length).toBeGreaterThan(10);
  });

  it("Given a valid session token When verifyAge is called with age < 18 Then it rejects deterministically with AGE_GATE_REQUIRED", () => {
    const now = 1_700_000_000_000;
    const svc = createAuthService({ jwtSecret: "test_secret", nowMs: () => now, userStoreFilePath: tempStorePath() });
    const guest = svc.createGuestSession();
    expect(guest.ok).toBe(true);
    if (!guest.ok) throw new Error("unreachable");

    const res = svc.verifyAge(guest.value.session.sessionToken, 17);
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.error).toEqual({
      code: "AGE_GATE_REQUIRED",
      message: "You must be 18 or older to use Badehaus X.",
      context: { minimumAge: 18 }
    });
  });

  it("Given a verified registered session without age verification When setHybridOptIn is called Then it rejects with AGE_GATE_REQUIRED", () => {
    const sent: Array<{ destination: string; code: string }> = [];
    const svc = createAuthService({
      jwtSecret: "test_secret",
      userStoreFilePath: tempStorePath(),
      onVerificationCodeIssued: (destination, code) => sent.push({ destination, code })
    });
    const reg = svc.register("user@example.com", "StrongPass1!", "+15555551234");
    expect(reg.ok).toBe(true);
    const verified = svc.verifyEmail("user@example.com", sent[0]?.code ?? "");
    expect(verified.ok).toBe(true);
    if (!verified.ok) throw new Error("unreachable");

    const res = svc.setHybridOptIn(verified.value.session.sessionToken, true);
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.error).toEqual({
      code: "AGE_GATE_REQUIRED",
      message: "You must be 18 or older to use Badehaus X.",
      context: { minimumAge: 18 }
    });
  });

  it("Given verified users When listRegisteredUserIds is called Then it returns only verified ids", () => {
    const sent: Array<{ destination: string; code: string }> = [];
    const svc = createAuthService({
      jwtSecret: "test_secret",
      userStoreFilePath: tempStorePath(),
      onVerificationCodeIssued: (destination, code) => sent.push({ destination, code })
    });

    const a = svc.register("a@example.com", "StrongPass1!", "+15555551234");
    const b = svc.register("b@example.com", "StrongPass2!", "+15555551235");
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);

    const codeForA = sent.find((x) => x.destination === "+15555551234")?.code ?? "";
    const verifiedA = svc.verifyEmail("a@example.com", codeForA);
    expect(verifiedA.ok).toBe(true);
    if (!verifiedA.ok) throw new Error("unreachable");

    const ids = svc.listRegisteredUserIds();
    expect(ids).toEqual([verifiedA.value.user.id]);
  });

  it("Given resend verification scenarios When resendVerificationCode is called Then deterministic outcomes are returned", () => {
    const sent: Array<{ destination: string; code: string }> = [];
    let now=1800000000000;
    const svc = createAuthService({
      nowMs:()=>now,
      jwtSecret: "test_secret",
      userStoreFilePath: tempStorePath(),
      onVerificationCodeIssued: (destination, code) => sent.push({ destination, code })
    });
    const invalid = svc.resendVerificationCode("not-an-email");
    expect(invalid.ok).toBe(false);
    if (invalid.ok) throw new Error("unreachable");
    expect(invalid.error).toEqual({ code: "UNAUTHORIZED_ACTION", message: "Invalid email." });

    const missing = svc.resendVerificationCode("missing@example.com");
    expect(missing.ok).toBe(false);
    if (missing.ok) throw new Error("unreachable");
    expect(missing.error).toEqual({ code: "UNAUTHORIZED_ACTION", message: "Email not registered." });

    const reg = svc.register("user@example.com", "StrongPass1!", "+15555551234");
    expect(reg.ok).toBe(true);
    now+=60001;
    const resent = svc.resendVerificationCode("user@example.com");
    expect(resent.ok).toBe(true);
    if (!resent.ok) throw new Error("unreachable");
    expect(resent.value).toEqual({ email: "user@example.com", verificationRequired: true });

    const verified = svc.verifyEmail("user@example.com", sent[sent.length - 1]?.code ?? "");
    expect(verified.ok).toBe(true);
    const already = svc.resendVerificationCode("user@example.com");
    expect(already.ok).toBe(false);
    if (already.ok) throw new Error("unreachable");
    expect(already.error).toEqual({ code: "UNAUTHORIZED_ACTION", message: "Email already verified." });
  });

  it("Given a verified + age-verified user When setHybridOptIn and setMode are called Then the session updates are persisted", () => {
    const sent: Array<{ destination: string; code: string }> = [];
    const svc = createAuthService({
      jwtSecret: "test_secret",
      userStoreFilePath: tempStorePath(),
      onVerificationCodeIssued: (destination, code) => sent.push({ destination, code })
    });
    const reg = svc.register("user@example.com", "StrongPass1!", "+15555551234");
    expect(reg.ok).toBe(true);
    const verified = svc.verifyEmail("user@example.com", sent[0]?.code ?? "");
    expect(verified.ok).toBe(true);
    if (!verified.ok) throw new Error("unreachable");
    const aged = svc.verifyAge(verified.value.session.sessionToken, 30);
    expect(aged.ok).toBe(true);
    if (!aged.ok) throw new Error("unreachable");
    const opt = svc.setHybridOptIn(aged.value.sessionToken, true);
    expect(opt.ok).toBe(true);
    if (!opt.ok) throw new Error("unreachable");
    const mode = svc.setMode(opt.value.sessionToken, "hybrid");
    expect(mode.ok).toBe(true);
    if (!mode.ok) throw new Error("unreachable");
    expect(mode.value.mode).toBe("hybrid");
  });

  it("Given an initial auth state When service is created Then state is hydrated and snapshotState returns users/sessions", () => {
    const svc = createAuthService({
      jwtSecret: "test_secret",
      initialState: {
        users: [
          {
            id: "u1",
            email: "seed@example.com",
            phoneE164: "+15555550000",
            userType: "registered",
            tier: "free",
            ageVerified: true,
            emailVerified: true,
            verificationCodeSaltB64: null,
            verificationCodeHashB64: null,
            verificationCodeExpiresAtMs: null,
            passwordSaltB64: Buffer.from("salt").toString("base64"),
            passwordHashB64: Buffer.from("hash").toString("base64"),
            createdAtMs: 1_700_000_000_000
          }
        ],
        sessions: [
          {
            sessionToken: "s1",
            userType: "registered",
            tier: "free",
            mode: "cruise",
            userId: "u1",
            ageVerified: true,
            hybridOptIn: false,
            expiresAtMs: Date.now() + 60_000
          }
        ]
      }
    });

    const session = svc.getSession("s1");
    expect(session.ok).toBe(true);
    const snapshot = svc.snapshotState();
    expect(snapshot.users).toHaveLength(1);
    expect(snapshot.sessions).toHaveLength(1);
  });

  it("Given onStateChanged throws When auth mutates state Then operation still succeeds", () => {
    const svc = createAuthService({
      jwtSecret: "test_secret",
      userStoreFilePath: tempStorePath(),
      onStateChanged: () => {
        throw new Error("persist failed");
      }
    });
    const res = svc.createGuestSession();
    expect(res.ok).toBe(true);
  });

  it("Given edge auth validation paths When called Then explicit errors are returned", () => {
    const svc = createAuthService({
      jwtSecret: "test_secret",
      userStoreFilePath: tempStorePath()
    });

    const badPhone = svc.register("user@example.com", "StrongPass1!", "123");
    expect(badPhone.ok).toBe(false);
    if (badPhone.ok) throw new Error("unreachable");
    expect(badPhone.error.code).toBe("UNAUTHORIZED_ACTION");

    const missingVerify = svc.verifyEmail("missing@example.com", "123456");
    expect(missingVerify.ok).toBe(false);
    if (missingVerify.ok) throw new Error("unreachable");
    expect(missingVerify.error.code).toBe("INVALID_VERIFICATION_CODE");

    const guest = svc.createGuestSession();
    expect(guest.ok).toBe(true);
    if (!guest.ok) throw new Error("unreachable");

    const badAge = svc.verifyAge(guest.value.session.sessionToken, Number.NaN);
    expect(badAge.ok).toBe(false);
    if (badAge.ok) throw new Error("unreachable");
    expect(badAge.error).toEqual({ code: "UNAUTHORIZED_ACTION", message: "Invalid age." });

    const guestHybrid = svc.setHybridOptIn(guest.value.session.sessionToken, true);
    expect(guestHybrid.ok).toBe(false);
    if (guestHybrid.ok) throw new Error("unreachable");
    expect(guestHybrid.error.code).toBe("ANONYMOUS_FORBIDDEN");
  });

  it("Given a non-hybrid-capable session When setMode is called to hybrid Then mode transition is rejected", () => {
    const sent: Array<{ destination: string; code: string }> = [];
    const svc = createAuthService({
      jwtSecret: "test_secret",
      userStoreFilePath: tempStorePath(),
      onVerificationCodeIssued: (destination, code) => sent.push({ destination, code })
    });
    const reg = svc.register("hybrid@example.com", "StrongPass1!", "+15555551234");
    expect(reg.ok).toBe(true);
    const verified = svc.verifyEmail("hybrid@example.com", sent[0]?.code ?? "");
    expect(verified.ok).toBe(true);
    if (!verified.ok) throw new Error("unreachable");
    const aged = svc.verifyAge(verified.value.session.sessionToken, 30);
    expect(aged.ok).toBe(true);
    if (!aged.ok) throw new Error("unreachable");

    const mode = svc.setMode(aged.value.sessionToken, "hybrid");
    expect(mode.ok).toBe(false);
    if (mode.ok) throw new Error("unreachable");
    expect(mode.error.code).toBe("INVALID_MODE_TRANSITION");
  });

  it("Given configured admin emails When registering that email Then user/session role is admin", () => {
    const sent: Array<{ destination: string; code: string }> = [];
    const svc = createAuthService({
      jwtSecret: "test_secret",
      userStoreFilePath: tempStorePath(),
      adminEmails: ["admin@example.com"],
      onVerificationCodeIssued: (destination, code) => sent.push({ destination, code })
    });
    const reg = svc.register("admin@example.com", "StrongPass1!", "+15555551234");
    expect(reg.ok).toBe(true);
    const verified = svc.verifyEmail("admin@example.com", sent[0]?.code ?? "");
    expect(verified.ok).toBe(true);
    if (!verified.ok) throw new Error("unreachable");
    expect(verified.value.user.role).toBe("admin");
    expect(verified.value.session.role).toBe("admin");
  });

  it("Given an existing user When banUser is called Then login/session are blocked until unban", () => {
    const sent: Array<{ destination: string; code: string }> = [];
    const svc = createAuthService({
      jwtSecret: "test_secret",
      userStoreFilePath: tempStorePath(),
      onVerificationCodeIssued: (destination, code) => sent.push({ destination, code })
    });
    const reg = svc.register("user@example.com", "StrongPass1!", "+15555551234");
    expect(reg.ok).toBe(true);
    const verified = svc.verifyEmail("user@example.com", sent[0]?.code ?? "");
    expect(verified.ok).toBe(true);
    if (!verified.ok) throw new Error("unreachable");

    const banned = svc.banUser(verified.value.user.id, "Abuse");
    expect(banned.ok).toBe(true);
    if (!banned.ok) throw new Error("unreachable");
    expect(banned.value.bannedReason).toBe("Abuse");

    const sessionAfterBan = svc.getSession(verified.value.session.sessionToken);
    expect(sessionAfterBan.ok).toBe(false);
    if (sessionAfterBan.ok) throw new Error("unreachable");
    expect(sessionAfterBan.error.code).toBe("INVALID_SESSION");

    const loginWhileBanned = svc.login("user@example.com", "StrongPass1!");
    expect(loginWhileBanned.ok).toBe(false);
    if (loginWhileBanned.ok) throw new Error("unreachable");
    expect(loginWhileBanned.error.code).toBe("USER_BANNED");

    const unbanned = svc.unbanUser(verified.value.user.id);
    expect(unbanned.ok).toBe(true);
    if (!unbanned.ok) throw new Error("unreachable");
    expect(unbanned.value.bannedAtMs).toBeNull();

    const loginAfterUnban = svc.login("user@example.com", "StrongPass1!");
    expect(loginAfterUnban.ok).toBe(true);
  });

  it("Given managed users When listUsers is called Then it returns admin moderation fields", () => {
    const sent: Array<{ destination: string; code: string }> = [];
    const svc = createAuthService({
      jwtSecret: "test_secret",
      userStoreFilePath: tempStorePath(),
      adminEmails: ["admin2@example.com"],
      onVerificationCodeIssued: (destination, code) => sent.push({ destination, code })
    });
    const regA = svc.register("admin2@example.com", "StrongPass1!", "+15555551234");
    const regB = svc.register("user2@example.com", "StrongPass2!", "+15555551235");
    expect(regA.ok).toBe(true);
    expect(regB.ok).toBe(true);
    expect(svc.listUsers().every(u => u.role !== "admin")).toBe(true);
    const verifiedAdmin = svc.verifyEmail("admin2@example.com", sent[0].code);
    expect(verifiedAdmin.ok).toBe(true);
    const users = svc.listUsers();
    expect(users.length).toBe(2);
    expect(users.some((u) => u.role === "admin")).toBe(true);
    expect(users.every((u) => "bannedAtMs" in u)).toBe(true);
  });

  it("Given invalid user ids for ban APIs When called Then explicit errors are returned", () => {
    const svc = createAuthService({
      jwtSecret: "test_secret",
      userStoreFilePath: tempStorePath()
    });
    const badBan = svc.banUser("", "");
    expect(badBan.ok).toBe(false);
    if (badBan.ok) throw new Error("unreachable");
    expect(badBan.error.code).toBe("UNAUTHORIZED_ACTION");

    const missingUnban = svc.unbanUser("missing");
    expect(missingUnban.ok).toBe(false);
    if (missingUnban.ok) throw new Error("unreachable");
    expect(missingUnban.error.code).toBe("USER_NOT_FOUND");

    const badUnban = svc.unbanUser("");
    expect(badUnban.ok).toBe(false);
    if (badUnban.ok) throw new Error("unreachable");
    expect(badUnban.error.code).toBe("UNAUTHORIZED_ACTION");
  });

  it("Given skip-email-verification mode with invalid non-empty phone When register is called Then it still validates E.164", () => {
    const svc = createAuthService({
      jwtSecret: "test_secret",
      skipEmailVerification: true,
      userStoreFilePath: tempStorePath()
    });
    const reg = svc.register("user@example.com", "password1", "123");
    expect(reg.ok).toBe(false);
    if (reg.ok) throw new Error("unreachable");
    expect(reg.error.code).toBe("UNAUTHORIZED_ACTION");
  });

  it("Given a session token with no matching user When getSession is called Then session is invalidated", () => {
    const svc = createAuthService({
      jwtSecret: "test_secret",
      initialState: {
        users: [],
        sessions: [
          {
            sessionToken: "orphan_session",
            userType: "registered",
            tier: "free",
            role: "user",
            mode: "cruise",
            userId: "missing_user",
            ageVerified: true,
            hybridOptIn: false,
            expiresAtMs: Date.now() + 60_000
          }
        ]
      }
    });
    const res = svc.getSession("orphan_session");
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.error.code).toBe("INVALID_SESSION");
  });

  it("reports ban status only after verifying the account password", () => {
    const auth = createAuthService({ jwtSecret: "fixture", initialState: { users: [], sessions: [] } });
    const account = auth.adminCreateUser("banned-fixture@example.com", "Fixture-pass123!", null, "registered", "free", "user");
    if (!account.ok) throw new Error("Expected fixture account");
    expect(auth.banUser(account.value.id, "fixture").ok).toBe(true);
    expect(auth.login(account.value.email, "wrong-password")).toMatchObject({ ok: false, error: { code: "UNAUTHORIZED_ACTION" } });
    expect(auth.login(account.value.email, "Fixture-pass123!")).toMatchObject({ ok: false, error: { code: "USER_BANNED" } });
  });

  it("Given a banned user in initial state When getSession is called Then USER_BANNED is returned", () => {
    const svc = createAuthService({
      jwtSecret: "test_secret",
      initialState: {
        users: [
          {
            id: "banned_1",
            email: "banned@example.com",
            phoneE164: null,
            userType: "registered",
            tier: "free",
            role: "user",
            ageVerified: true,
            emailVerified: true,
            bannedAtMs: Date.now() - 1000,
            bannedReason: "policy",
            verificationCodeSaltB64: null,
            verificationCodeHashB64: null,
            verificationCodeExpiresAtMs: null,
            passwordSaltB64: Buffer.from("salt").toString("base64"),
            passwordHashB64: Buffer.from("hash").toString("base64"),
            createdAtMs: Date.now() - 2000
          }
        ],
        sessions: [
          {
            sessionToken: "banned_session",
            userType: "registered",
            tier: "free",
            role: "user",
            mode: "cruise",
            userId: "banned_1",
            ageVerified: true,
            hybridOptIn: false,
            expiresAtMs: Date.now() + 60_000
          }
        ]
      }
    });
    const res = svc.getSession("banned_session");
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.error.code).toBe("USER_BANNED");
  });

  it("Given stale session role in initial state When getSession is called Then role is refreshed from user", () => {
    const svc = createAuthService({
      jwtSecret: "test_secret",
      initialState: {
        users: [
          {
            id: "admin_user_1",
            email: "admin3@example.com",
            phoneE164: null,
            userType: "registered",
            tier: "free",
            role: "admin",
            ageVerified: true,
            emailVerified: true,
            bannedAtMs: null,
            bannedReason: null,
            verificationCodeSaltB64: null,
            verificationCodeHashB64: null,
            verificationCodeExpiresAtMs: null,
            passwordSaltB64: Buffer.from("salt").toString("base64"),
            passwordHashB64: Buffer.from("hash").toString("base64"),
            createdAtMs: Date.now() - 2000
          }
        ],
        sessions: [
          {
            sessionToken: "stale_role_session",
            userType: "registered",
            tier: "free",
            role: "user",
            mode: "cruise",
            userId: "admin_user_1",
            ageVerified: true,
            hybridOptIn: false,
            expiresAtMs: Date.now() + 60_000
          }
        ]
      }
    });
    const res = svc.getSession("stale_role_session");
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.value.role).toBe("admin");
  });

  it("Given skip-email-verification and unverified persisted user When login is called Then user is auto-verified", () => {
    const password = "StrongPass1!";
    const salt = Buffer.from("0123456789abcdef");
    const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString("base64");
    const svc = createAuthService({
      jwtSecret: "test_secret",
      skipEmailVerification: true,
      initialState: {
        users: [
          {
            id: "u_auto_verify",
            email: "autoverify@example.com",
            phoneE164: null,
            userType: "registered",
            tier: "free",
            role: "user",
            ageVerified: true,
            emailVerified: false,
            bannedAtMs: null,
            bannedReason: null,
            verificationCodeSaltB64: null,
            verificationCodeHashB64: null,
            verificationCodeExpiresAtMs: null,
            passwordSaltB64: salt.toString("base64"),
            passwordHashB64: hash,
            createdAtMs: Date.now() - 1000
          }
        ],
        sessions: []
      }
    });
    const login = svc.login("autoverify@example.com", password);
    expect(login.ok).toBe(true);
    if (!login.ok) throw new Error("unreachable");
    expect(login.value.user.email).toBe("autoverify@example.com");
    expect(svc.snapshotState().users.find(user => user.email === "autoverify@example.com")?.emailVerified).toBe(true);
  });

  it("Given a configured admin email with a stored non-admin role When login is called Then requires fresh email verification", () => {
    const password = "StrongPass1!";
    const salt = Buffer.from("fedcba9876543210");
    const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString("base64");
    const svc = createAuthService({
      jwtSecret: "test_secret",
      adminEmails: ["promote@example.com"],
      verificationCodeGenerator: () => "123456",
      onVerificationCodeIssued: () => {},
      initialState: {
        users: [
          {
            id: "u_promote",
            email: "promote@example.com",
            phoneE164: null,
            userType: "registered",
            tier: "free",
            role: "user",
            ageVerified: true,
            emailVerified: true,
            bannedAtMs: null,
            bannedReason: null,
            verificationCodeSaltB64: null,
            verificationCodeHashB64: null,
            verificationCodeExpiresAtMs: null,
            passwordSaltB64: salt.toString("base64"),
            passwordHashB64: hash,
            createdAtMs: Date.now() - 1000
          }
        ],
        sessions: []
      }
    });

    const login = svc.login("promote@example.com", password);
    expect(login.ok).toBe(false);
    if (login.ok) throw new Error("unreachable");
    expect(login.error.code).toBe("EMAIL_VERIFICATION_REQUIRED");
    expect(svc.listUsers()[0].role).toBe("user");
    const verified = svc.verifyEmail("promote@example.com", "123456");
    if (!verified.ok) throw new Error(verified.error.message);
    expect(verified.value.session.role).toBe("admin");
  });

  it("Given a session issued before administrator promotion When verification succeeds Then the old session is revoked", () => {
    const service = createAuthService({
      jwtSecret: "test_secret",
      initialState: { users: [], sessions: [] },
      adminEmails: ["promote-session@example.com"],
      verificationCodeGenerator: () => "123456",
      onVerificationCodeIssued: () => undefined
    });
    const registered = service.register("promote-session@example.com", "StrongPass1!", "+15555551234");
    expect(registered.ok).toBe(true);
    const snapshot = service.snapshotState();
    const user = snapshot.users[0];
    service.replaceState({
      users: snapshot.users,
      sessions: [{
        sessionToken: "pre-promotion-session", userType: "registered", tier: "free", role: "user", mode: "cruise",
        userId: user.id, ageVerified: false, hybridOptIn: false, expiresAtMs: Date.now() + 60_000
      }]
    });
    const verified = service.verifyEmail("promote-session@example.com", "123456");
    expect(verified.ok).toBe(true);
    if (!verified.ok) throw new Error("unreachable");
    expect(verified.value.session.role).toBe("admin");
    expect(service.getSession("pre-promotion-session")).toMatchObject({ ok: false, error: { code: "INVALID_SESSION" } });
  });

  it("Given a persisted user store with malformed user entries When service loads Then malformed entries are ignored", () => {
    const store = tempStorePath();
    const password = "StrongPass1!";
    const salt = Buffer.from("0011223344556677");
    const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString("base64");
    fs.mkdirSync(path.dirname(store), { recursive: true });
    fs.writeFileSync(
      store,
      JSON.stringify({
        version: 1,
        users: [
          {
            id: 123,
            email: "bad@example.com",
            userType: "registered",
            tier: "free",
            emailVerified: true,
            passwordSaltB64: salt.toString("base64"),
            passwordHashB64: hash,
            createdAtMs: Date.now()
          },
          {
            id: "u_valid_store",
            email: "valid@example.com",
            phoneE164: null,
            userType: "registered",
            tier: "free",
            role: "user",
            ageVerified: true,
            emailVerified: true,
            bannedAtMs: null,
            bannedReason: null,
            verificationCodeSaltB64: null,
            verificationCodeHashB64: null,
            verificationCodeExpiresAtMs: null,
            passwordSaltB64: salt.toString("base64"),
            passwordHashB64: hash,
            createdAtMs: Date.now() - 1000
          }
        ]
      }),
      "utf8"
    );

    const svc = createAuthService({ jwtSecret: "test_secret", userStoreFilePath: store });
    const login = svc.login("valid@example.com", password);
    expect(login.ok).toBe(true);
    if (!login.ok) throw new Error("unreachable");

    const badLogin = svc.login("bad@example.com", password);
    expect(badLogin.ok).toBe(false);
    if (badLogin.ok) throw new Error("unreachable");
    expect(badLogin.error.code).toBe("UNAUTHORIZED_ACTION");
  });
});

it("uses reconciled verification attempt state and expires its fifteen-minute window", () => {
  let now = 1_800_000_000_000;
  const auth = createAuthService({ jwtSecret: "verification-fixture", nowMs: () => now,
    initialState: { users: [], sessions: [] }, emailOnlyVerification: true,
    verificationCodeGenerator: () => "123456", onVerificationCodeIssued: () => undefined });
  const email = "reconcile@example.invalid";
  expect(auth.register(email, "Strong-Test123!", "").ok).toBe(true);
  expect(auth.verifyEmail(email, "000000")).toMatchObject({ error: { code: "INVALID_VERIFICATION_CODE" } });
  const before = auth.snapshotState().users[0];
  auth.replaceState({ users: [{ ...before, verificationAttemptCount: 5 }], sessions: [] });
  expect(auth.verifyEmail(email, "123456")).toMatchObject({ error: { code: "RATE_LIMITED" } });
  expect(auth.snapshotState().users[0].verificationAttemptCount).toBe(5);
  now += 900_001;
  expect(auth.resendVerificationCode(email).ok).toBe(true);
  expect(auth.verifyEmail(email, "000000")).toMatchObject({ error: { code: "INVALID_VERIFICATION_CODE" } });
  expect(auth.snapshotState().users[0]).toMatchObject({ verificationAttemptCount: 1, verificationAttemptStartedAtMs: now });
});

it("prunes expired sessions without token reuse and publishes only one changed snapshot", () => {
  let now = 1000;
  const onStateChanged = jest.fn();
  const auth = createAuthService({ jwtSecret: "fixture", nowMs: () => now, guestSessionLifetimeMinutes: 1,
    initialState: { users: [], sessions: [] }, onStateChanged });
  const expired = auth.createGuestSession();
  now += 30_000;
  const active = auth.createGuestSession();
  if (!expired.ok || !active.ok) throw new Error("Expected fixture sessions.");
  now += 30_000;
  onStateChanged.mockClear();
  auth.pruneExpiredSessions();
  auth.pruneExpiredSessions();
  expect(onStateChanged).toHaveBeenCalledTimes(1);
  expect(auth.snapshotState().sessions).toEqual([active.value.session]);
});
