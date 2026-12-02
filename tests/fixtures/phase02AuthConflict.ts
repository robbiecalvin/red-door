import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Pool } from "pg";
import { createPostgresAuthStateRepository } from "../../backend/src/repositories/postgresAuthStateRepository";
import { ensurePostgresSchema } from "../../backend/src/repositories/postgresCore";
import { createHash } from "node:crypto";
import { createTlsMail } from "./tlsMail";
import { createAuthService } from "../../backend/src/services/authService";

const fixtureUrl = process.env.PHASE02_FIXTURE_DATABASE;
const password = "Synthetic-password123!";
const jwtSecret = "phase02-auth-fixture";

async function stop(child: ChildProcess) {
  if (child.exitCode === null && child.signalCode === null) {
    const exit = once(child, "exit").then(() => true);
    child.kill("SIGTERM");
    const graceful = await Promise.race([exit, delay(5000).then(() => false)]);
    if (!graceful && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    if (!graceful) await Promise.race([exit, delay(1000)]);
  }
}

async function run() {
  assert.ok(fixtureUrl, "Provide the isolated Phase 02 PostgreSQL fixture URL.");
  const database = new URL(fixtureUrl);
  assert.equal(database.hostname, "127.0.0.1");
  assert.equal(database.searchParams.has("host"), false, "Reject pg connection-string host overrides.");
  assert.equal(database.pathname, "/phase02");
  assert.equal(database.username, "phase02");
  const pool = new Pool({ connectionString: fixtureUrl });
  const dir = await mkdtemp(join(tmpdir(), "phase02-auth-writers-"));
  const children: ChildProcess[] = [];
  const mail = await createTlsMail(dir);

  async function start(label: string, edition = "standalone") {
    const child = spawn(process.execPath, ["--import", require.resolve("tsx"), "--require", resolve(__dirname, "phase02-auth-controls.cjs"), resolve(__dirname, "../../backend/src/server.ts")], {
      cwd: dir, env: { PATH: process.env.PATH, DATABASE_URL: fixtureUrl, PORT: "3012",
        JWT_SECRET: jwtSecret, DUALMODE_EDITION: edition, ANALYTICS_ENABLED: "false",
        PGAPPNAME: label, SMTP_HOST: "127.0.0.1", SMTP_PORT: String(mail.port), SMTP_SECURE: "true",
        SMTP_USER: "fixture-user", SMTP_PASS: "fixture-pass", SMTP_FROM: "fixture@example.invalid", NODE_EXTRA_CA_CERTS: mail.ca },
      stdio: ["ignore", "pipe", "pipe", "ipc"]
    });
    children.push(child);
    const port = await new Promise<number>((done, fail) => {
      let out = "";
      const timer = setTimeout(() => fail(new Error("Backend startup timed out.")), 15_000);
      child.stderr!.on("data", chunk => { out += chunk; });
      child.stdout!.resume();
      child.on("message", (message: { event?: string; port?: number }) => {
        if (message.event === "listening" && message.port) {
          clearTimeout(timer);
          done(message.port);
        }
      });
      child.once("exit", code => { clearTimeout(timer); fail(new Error(`Backend exited (${code}): ${out}`)); });
    });
    return { child, base: `http://127.0.0.1:${port}` };
  }

  function event(child: ChildProcess, expected: string) {
    return new Promise<{ event?: string; count?: number }>((done, fail) => {
      const listener = (message: { event?: string; count?: number }) => {
        if (message.event !== expected) return;
        clearTimeout(timeout);
        child.off("message", listener);
        done(message);
      };
      const timeout = setTimeout(() => {
        child.off("message", listener);
        fail(new Error(`Timed out waiting for ${expected}.`));
      }, 5000);
      child.on("message", listener);
    });
  }
  async function configure(child: ChildProcess, controls: object) {
    const ready = event(child, "configured");
    child.send({ configure: controls });
    await ready;
  }

  async function request(base: string, route: string, token: string, body?: unknown, method = "PUT") {
    const response = await fetch(base + route, {
      method: body === undefined ? "GET" : method, signal: AbortSignal.timeout(10_000),
      headers: { "x-session-token": token, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: response.status, body: await response.json() };
  }

  try {
    await ensurePostgresSchema(pool);
    const repo = createPostgresAuthStateRepository(pool);
    const empty = await repo.loadState();
    assert.deepEqual(empty, { users: [], sessions: [] }, "Use a fresh disposable fixture database.");
    const seed = createAuthService({ jwtSecret, initialState: empty });
    function account(name: string, role: "user" | "admin" = "user") {
      const email = name + "@example.invalid";
      const created = seed.adminCreateUser(email, password, null, "registered", "free", role);
      assert.ok(created.ok);
      const loggedIn = seed.login(email, password);
      assert.ok(loggedIn.ok && loggedIn.value.session);
      return { id: created.value.id, token: loggedIn.value.session.sessionToken, email };
    }
    const first = account("phase02-first");
    const other = account("phase02-other");
    const removed = account("phase02-removed");
    const ambiguous = account("phase02-ambiguous");
    const normalDeletion = account("phase02-delete-normal");
    const lostAckDeletion = account("phase02-delete-lost-ack");
    const retryDeletion = account("phase02-delete-retry");
    const admin = account("phase02-deletion-admin", "admin");
    const verification = createAuthService({ jwtSecret, initialState: { users: [], sessions: [] },
      emailOnlyVerification: true, verificationCodeGenerator: () => "123456", onVerificationCodeIssued: () => undefined });
    const verifyAddress = "phase02-verify@example.invalid";
    assert.ok(verification.register(verifyAddress, password, "").ok);
    const verifyRow = verification.snapshotState().users[0];
    const reset = "a".repeat(64);
    const ambiguousReset = "b".repeat(64);
    const initial = seed.snapshotState();
    await repo.saveState({
      users: [...initial.users.map(user => user.id === other.id || user.id === ambiguous.id ? {
        ...user, passwordResetTokenHash: createHash("sha256").update(user.id === other.id ? reset : ambiguousReset).digest("hex"),
        passwordResetExpiresAtMs: Date.now() + 900000
      } : user), { ...verifyRow, verificationLastSentAtMs: Date.now() - 120000 }],
      sessions: [...initial.sessions, {
        ...initial.sessions[0], sessionToken: "fixture-expired-without-reuse", expiresAtMs: Date.now() - 60000
      }]
    });
    const a = await start("phase02-a");
    const b = await start("phase02-b");

    assert.equal((await request(a.base, "/account/privacy", first.token, { analyticsConsent: true })).status, 200);
    assert.equal((await request(b.base, "/account/privacy", first.token, { analyticsConsent: false })).status, 503);
    assert.equal((await request(b.base, "/account/privacy", other.token, { analyticsConsent: true })).status, 200,
      "A stale account write must not poison the next unrelated operation.");
    assert.equal((await request(b.base, "/account/privacy", first.token)).body.analyticsConsent, true);
    const firstResult = await repo.loadState();
    assert.ok(!firstResult.sessions.some(session => session.sessionToken === "fixture-expired-without-reuse"));
    assert.equal(firstResult.users.find(row => row.id === first.id)?.plusData?.analyticsConsent, true);
    assert.equal(firstResult.users.find(row => row.id === other.id)?.plusData?.analyticsConsent, true);

    // Hold a newer row version in a real PostgreSQL transaction. The stale
    // update waits for its lock while another request reaches B's save queue.
    const locker = await pool.connect();
    const waitFor = async (predicate: () => Promise<boolean>) => {
      const deadline = Date.now() + 5000;
      while (!await predicate()) {
        if (Date.now() >= deadline) throw new Error("Timed out waiting for fixture synchronization.");
        await delay(10);
      }
    };
    let conflicting: ReturnType<typeof request> | undefined;
    let independent: ReturnType<typeof request> | undefined;
    let dependent: ReturnType<typeof request> | undefined;
    try {
      await locker.query("BEGIN");
      await locker.query("UPDATE auth_users SET phone_e164 = $1 WHERE id = $2", ["+15550100100", first.id]);
      conflicting = request(b.base, "/account/privacy", first.token, { analyticsConsent: false });
      await waitFor(async () => (await pool.query(
        "SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock'", ["phase02-b"]
      )).rowCount! > 0);
      independent = request(b.base, "/account/privacy", other.token, { analyticsConsent: false });
      await waitFor(async () => (await request(b.base, "/account/privacy", other.token)).body.analyticsConsent === false);
      await configure(b.child, { observe: true });
      const dependentQueued = event(b.child, "queued");
      dependent = request(b.base, "/account/privacy", first.token, { analyticsConsent: true });
      await dependentQueued;
      await waitFor(async () => (await request(b.base, "/account/privacy", first.token)).body.analyticsConsent === true);
      await locker.query("COMMIT");
      assert.deepEqual((await Promise.all([conflicting, independent, dependent])).map(response => response.status), [503, 200, 503]);
    } finally {
      await locker.query("ROLLBACK");
      locker.release();
      await Promise.allSettled([conflicting, independent, dependent]);
    }
    assert.equal((await request(b.base, "/account/privacy", first.token)).body.analyticsConsent, true);
    assert.equal((await request(b.base, "/account/privacy", other.token)).body.analyticsConsent, false);
    let concurrent = await repo.loadState();
    assert.equal(concurrent.users.find(row => row.id === first.id)?.phoneE164, "+15550100100");
    assert.equal(concurrent.users.find(row => row.id === other.id)?.plusData?.analyticsConsent, false);

    // Equal-valued requests both enter the queue before the SQL lock is released.
    for (const scenario of [
      { request: true, remote: null, statuses: [200, 200] },
      { request: false, remote: true, statuses: [503, 503] },
      { request: false, remote: false, statuses: [503, 200] }
    ]) {
      await configure(b.child, { observe: true });
      const client = await pool.connect();
      const inFlight: ReturnType<typeof request>[] = [];
      let responses: Awaited<ReturnType<typeof request>>[];
      try {
        await client.query("BEGIN");
        if (scenario.remote === null) {
          await client.query("SELECT id FROM auth_users WHERE id = $1 FOR UPDATE", [other.id]);
          // Exercise a genuine transition and an equal request behind it.
          await client.query("ROLLBACK");
          assert.equal((await request(b.base, "/account/privacy", other.token, { analyticsConsent: false })).status, 200);
          await client.query("BEGIN");
          await client.query("SELECT id FROM auth_users WHERE id = $1 FOR UPDATE", [other.id]);
        } else {
          await client.query("UPDATE auth_users SET plus_data = jsonb_set(plus_data, '{analyticsConsent}', to_jsonb($2::boolean)) WHERE id = $1",
            [other.id, scenario.remote]);
        }
        for (let n = 0; n < 2; n++) {
          const queued = event(b.child, "queued");
          inFlight.push(request(b.base, "/account/privacy", other.token, { analyticsConsent: scenario.request }));
          await queued;
        }
        if (scenario.remote === true) {
          const queued = event(b.child, "queued");
          inFlight.push(request(b.base, "/account/privacy", first.token, { analyticsConsent: false }));
          await queued;
        }
        await client.query("COMMIT");
        responses = await Promise.all(inFlight);
      } finally {
        await client.query("ROLLBACK");
        client.release();
        await Promise.allSettled(inFlight);
      }
      assert.deepEqual(responses.map(response => response.status),
        scenario.remote === true ? [...scenario.statuses, 200] : scenario.statuses);
      const expected = scenario.remote ?? scenario.request;
      for (const response of responses.slice(0, 2).filter(row => row.status === 200)) assert.equal(response.body.analyticsConsent, expected);
      assert.equal((await request(b.base, "/account/privacy", other.token)).body.analyticsConsent, expected);
      assert.equal((await repo.loadState()).users.find(row => row.id === other.id)?.plusData?.analyticsConsent, expected);
    }
    await configure(b.child, {});
    assert.equal((await repo.loadState()).users.find(row => row.id === first.id)?.plusData?.analyticsConsent, false);
    assert.equal((await request(b.base, "/account/privacy", first.token, { analyticsConsent: true })).status, 200);

    // Unequal cache histories and serializable row checks must preserve the
    // five-guess limit across independent HTTP processes.
    const verify = (base: string, code = "000000") =>
      request(base, "/auth/verify-email", "", { email: verifyAddress, code }, "POST");
    assert.equal((await verify(b.base)).body.code, "INVALID_VERIFICATION_CODE");
    assert.equal((await verify(a.base)).status, 503);
    const guesses = await Promise.all([verify(a.base), verify(a.base), verify(a.base), verify(a.base), verify(a.base), verify(a.base)]);
    assert.ok(guesses.every(result => result.status !== 200));
    const locked = (await repo.loadState()).users.find(row => row.id === verifyRow.id)!;
    assert.equal(locked.verificationAttemptCount, 5);
    const resend = await request(b.base, "/auth/resend-verification", "", { email: verifyAddress }, "POST");
    assert.equal(resend.status, 503);
    assert.equal((await request(b.base, "/auth/resend-verification", "", { email: verifyAddress }, "POST")).status, 200);
    assert.equal((await verify(b.base)).body.code, "RATE_LIMITED");
    assert.equal((await repo.loadState()).users.find(row => row.id === verifyRow.id)?.verificationAttemptCount, 5);

    const recoveredPassword = "Recovered-fixture-password789!";
    const resetPassword = (value: string) => request(b.base, "/auth/password-reset/confirm", "", { token: reset, password: value }, "POST");
    await configure(b.child, { saveFault: "before", failLoad: true });
    assert.equal((await resetPassword(recoveredPassword)).status, 503);
    assert.equal((await request(b.base, "/health", "")).status, 200);
    const failedReads = await Promise.all([request(b.base, "/session", other.token), request(b.base, "/session", other.token)]);
    assert.deepEqual(failedReads.map(result => result.status), [503, 503]);
    assert.equal((await repo.loadState()).users.find(row => row.id === other.id)?.passwordResetTokenHash,
      createHash("sha256").update(reset).digest("hex"));
    await configure(b.child, { pauseLoad: true });
    const loading = event(b.child, "loading");
    const recoveredReads = [request(b.base, "/session", other.token), request(b.base, "/session", other.token)];
    await loading;
    b.child.send({ releaseLoad: true });
    assert.deepEqual((await Promise.all(recoveredReads)).map(result => result.status), [200, 200]);
    assert.equal((await resetPassword(recoveredPassword)).status, 200);
    assert.equal((await request(b.base, "/session", other.token)).status, 401);
    const confirmAmbiguous = (value: string) => request(b.base, "/auth/password-reset/confirm", "",
      { token: ambiguousReset, password: value }, "POST");
    await configure(b.child, { saveFault: "after" });
    assert.equal((await confirmAmbiguous(recoveredPassword)).status, 503);
    assert.equal((await request(b.base, "/session", ambiguous.token)).status, 401);
    assert.notEqual((await confirmAmbiguous(password)).status, 200);
    assert.equal((await request(b.base, "/auth/login", "", { email: ambiguous.email, password: recoveredPassword }, "POST")).status, 200);
    const recoveredLogin = await request(b.base, "/auth/login", "", { email: other.email, password: recoveredPassword }, "POST");
    assert.equal(recoveredLogin.status, 200);
    other.token = recoveredLogin.body.session.sessionToken;

    concurrent = await repo.loadState();
    // Another writer replaces credentials and erases a third user. A stale
    // session write must never recreate either database session.
    // A remains stale on the first account, so use the already reconciled B
    // to issue a session the repository's earlier snapshot has never seen.
    const extraLogin = await request(b.base, "/auth/login", "", { email: first.email, password }, "POST");
    assert.equal(extraLogin.status, 200);
    const extraToken = extraLogin.body.session.sessionToken;
    const credentials = createAuthService({ jwtSecret, initialState: { users: [], sessions: [] } });
    const replacement = "Different-fixture-password456!";
    const generated = credentials.adminCreateUser(first.email, replacement, null, "registered", "free", "user");
    assert.ok(generated.ok);
    await repo.saveState({
      users: concurrent.users.filter(row => row.id !== removed.id).map(row => row.id === first.id ? {
        ...row, passwordHashB64: generated.value.passwordHashB64, passwordSaltB64: generated.value.passwordSaltB64
      } : row),
      sessions: concurrent.sessions.filter(row => row.userId !== removed.id && row.userId !== first.id)
    });
    assert.equal((await request(b.base, "/mode/hybrid-opt-in", first.token, { optIn: true }, "POST")).status, 503);
    assert.equal((await request(b.base, "/session", first.token)).status, 401);
    assert.equal((await request(b.base, "/session", removed.token)).status, 401);
    assert.equal((await request(b.base, "/session", extraToken)).status, 401);
    assert.equal((await request(a.base, "/account/privacy", removed.token, { analyticsConsent: true })).status, 503);
    assert.equal((await request(a.base, "/session", removed.token)).status, 401);
    assert.notEqual((await request(b.base, "/auth/login", "", { email: first.email, password }, "POST")).status, 200);
    const replacementLogin = await request(b.base, "/auth/login", "", { email: first.email, password: replacement }, "POST");
    assert.equal(replacementLogin.status, 200);
    assert.equal((await request(b.base, "/account/privacy", other.token, { analyticsConsent: true })).status, 200);
    const final = await repo.loadState();
    assert.equal(final.users.some(row => row.id === removed.id), false);
    assert.equal(final.sessions.some(row => [first.token, removed.token, extraToken].includes(row.sessionToken)), false);
    await stop(b.child);
    const restarted = await start("phase02-b-restarted");
    assert.equal((await request(restarted.base, "/account/privacy", other.token)).body.analyticsConsent, true);
    assert.equal((await request(restarted.base, "/account/privacy", replacementLogin.body.session.sessionToken)).body.analyticsConsent, true);
    assert.equal((await verify(restarted.base)).body.code, "RATE_LIMITED");
    await pool.query(`UPDATE auth_users SET verification_security = jsonb_set(verification_security,
      '{verificationAttemptStartedAtMs}', to_jsonb($2::bigint)) WHERE id = $1`, [verifyRow.id, Date.now() - 901000]);
    const afterWindow = await start("phase02-after-window");
    assert.equal((await verify(afterWindow.base)).body.code, "INVALID_VERIFICATION_CODE");
    assert.equal((await repo.loadState()).users.find(row => row.id === verifyRow.id)?.verificationAttemptCount, 1);
    const play = await start("phase02-deletion", "google-play");
    async function deletionJob(id: string) {
      const result = await pool.query("SELECT data->'settings'->'accountDeletionJobs'->($1::text) AS job FROM community_state WHERE id = 'main'", [id]);
      return result.rows[0]?.job as { requestedAt: number; completedAt?: number } | null;
    }
    async function tick(child: ChildProcess) {
      const scanned = event(child, "jobsRead");
      child.send({ retryDeletion: true });
      await scanned;
    }
    async function countCleanup(child: ChildProcess) {
      const count = event(child, "cleanupRuns");
      child.send({ readCleanupRuns: true });
      return (await count).count;
    }
    async function confirmDeletion(target: { id: string; email: string }, fault?: "before" | "after") {
      const before = mail.messages.length;
      assert.equal((await request(play.base, "/account-deletion/request", "", { email: target.email }, "POST")).status, 200);
      const code = /account deletion code is ([A-Za-z0-9_-]{32})/.exec(await mail.next(before))?.[1];
      assert.ok(code);
      if (fault) await configure(play.child, { eraseFault: { id: target.id, phase: fault } });
      return request(play.base, "/account-deletion/confirm", "", { confirmation: "DELETE", code }, "POST");
    }

    assert.equal((await request(play.base, "/admin/account-deletion", normalDeletion.token)).status, 403);
    assert.equal((await request(play.base, "/account-deletion/confirm", "", { confirmation: "DELETE", code: "x".repeat(32) }, "POST")).status, 400);
    assert.equal(await deletionJob(normalDeletion.id), null);
    const replyKey = `cruise::user:${normalDeletion.id}::user:${other.id}:${other.id}`;
    const preservedKey = `cruise::user:${first.id}::user:${other.id}:${other.id}`;
    const scheduled = Date.now() + 600000;
    await pool.query(`UPDATE community_state SET data = jsonb_set(data, '{settings}', (data->'settings') || $1::jsonb)
      WHERE id = 'main'`, [JSON.stringify({
      customerAutoReplyQueue: [
        { key: replyKey, fromKey: `user:${normalDeletion.id}`, recipientId: other.id, dueAt: scheduled, expiresAt: scheduled },
        { key: preservedKey, fromKey: `user:${first.id}`, recipientId: other.id, dueAt: scheduled, expiresAt: scheduled }
      ],
      customerAutoReplyWindow: { [replyKey]: {}, [preservedKey]: {} },
      customerAutoReplyIntents: { [replyKey]: [], [preservedKey]: [] }
    })]);
    assert.equal((await confirmDeletion(normalDeletion)).body.status, "deleted");
    assert.ok((await deletionJob(normalDeletion.id))?.completedAt);
    const settings = (await pool.query("SELECT data->'settings' AS settings FROM community_state WHERE id = 'main'")).rows[0].settings;
    assert.deepEqual(settings.customerAutoReplyQueue.map((job: { key: string }) => job.key), [preservedKey]);
    assert.deepEqual(Object.keys(settings.customerAutoReplyWindow), [preservedKey]);
    assert.deepEqual(Object.keys(settings.customerAutoReplyIntents), [preservedKey]);

    assert.equal((await confirmDeletion(lostAckDeletion, "after")).status, 202);
    assert.equal((await deletionJob(lostAckDeletion.id))?.completedAt, undefined);
    assert.equal((await repo.loadState()).users.some(user => user.id === lostAckDeletion.id), false);
    assert.equal((await request(play.base, "/session", lostAckDeletion.token)).status, 401);
    await tick(play.child);
    await waitFor(async () => Boolean((await deletionJob(lostAckDeletion.id))?.completedAt));

    assert.equal((await confirmDeletion(retryDeletion, "before")).status, 202);
    assert.equal((await deletionJob(retryDeletion.id))?.completedAt, undefined);
    assert.equal((await repo.loadState()).users.some(user => user.id === retryDeletion.id), true);
    await tick(play.child);
    await waitFor(async () => Boolean((await deletionJob(retryDeletion.id))?.completedAt));
    const stateAfterDeletion = await repo.loadState();
    const deleted = [normalDeletion.id, lostAckDeletion.id, retryDeletion.id];
    assert.ok(!stateAfterDeletion.users.some(user => deleted.includes(user.id)));
    assert.ok(!stateAfterDeletion.sessions.some(session => session.userId && deleted.includes(session.userId)));
    const completed = await Promise.all(deleted.map(deletionJob));
    const cleanups = await countCleanup(play.child);
    assert.equal(cleanups, 5);
    await tick(play.child);
    assert.equal(await countCleanup(play.child), cleanups);
    await stop(play.child);
    const playRestart = await start("phase02-deletion-restart", "google-play");
    await tick(playRestart.child);
    assert.equal(await countCleanup(playRestart.child), 0);
    assert.deepEqual(await Promise.all(deleted.map(deletionJob)), completed);
    assert.deepEqual((await request(playRestart.base, "/admin/account-deletion", admin.token)).body.pending, []);
    const authoritative = await repo.loadState();
    await assert.rejects(repo.saveState(authoritative, { users: [], sessions: [], absentUserId: admin.id }),
      /changed in another writer/);
    const erasedAccount = { users: [], sessions: [], absentUserId: lostAckDeletion.id };
    await pool.query(`INSERT INTO auth_sessions
      (session_token, user_type, tier, role, mode, user_id, age_verified, hybrid_opt_in, expires_at_ms)
      VALUES ($1, 'registered', 'free', 'user', 'cruise', $2, true, false, $3)`,
      ["fixture-orphan", lostAckDeletion.id, Date.now() + 60_000]);
    await assert.rejects(repo.saveState(authoritative, erasedAccount), /changed in another writer/,
      "An orphan session must block the erasure assertion even when the account is absent.");
    await pool.query("DELETE FROM auth_sessions WHERE session_token = $1", ["fixture-orphan"]);
    await repo.saveState(authoritative, erasedAccount);

  } finally {
    await Promise.all(children.map(stop));
    await pool.end();
    await mail.close();
    await rm(dir, { recursive: true, force: true });
  }
}

void run().then(() => console.log("PASS: Phase 02 production multi-writer auth recovery."), error => {
  console.error(error);
  process.exitCode = 1;
});
