import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Pool } from "pg";
import { createPostgresAuthStateRepository } from "../../backend/src/repositories/postgresAuthStateRepository";
import { ensurePostgresSchema } from "../../backend/src/repositories/postgresCore";
import { createAuthService } from "../../backend/src/services/authService";

const fixtureUrl = process.env.PHASE02_FIXTURE_DATABASE;
const password = "Synthetic-password123!";
const jwtSecret = "phase02-auth-fixture";

async function stop(child: ChildProcess) {
  if (child.exitCode === null && child.signalCode === null) {
    const exit = once(child, "exit");
    child.kill("SIGTERM");
    await exit;
  }
}

async function run() {
  assert.ok(fixtureUrl, "Provide the isolated Phase 02 PostgreSQL fixture URL.");
  const database = new URL(fixtureUrl);
  assert.equal(database.hostname, "127.0.0.1");
  assert.equal(database.pathname, "/phase02");
  assert.equal(database.username, "phase02");
  const pool = new Pool({ connectionString: fixtureUrl });
  const dir = await mkdtemp(join(tmpdir(), "phase02-auth-writers-"));
  const children: ChildProcess[] = [];

  async function start(label: string) {
    const reservation = createServer().listen(0, "127.0.0.1");
    await once(reservation, "listening");
    const { port } = reservation.address() as AddressInfo;
    await new Promise<void>((done, fail) => reservation.close(error => error ? fail(error) : done()));
    const child = spawn(process.execPath, ["--import", require.resolve("tsx"), resolve(__dirname, "../../backend/src/server.ts")], {
      cwd: dir, env: { PATH: process.env.PATH, DATABASE_URL: fixtureUrl, PORT: String(port),
        JWT_SECRET: jwtSecret, DUALMODE_EDITION: "standalone", ANALYTICS_ENABLED: "false",
        PGAPPNAME: label },
      stdio: ["ignore", "pipe", "pipe"]
    });
    children.push(child);
    await new Promise<void>((done, fail) => {
      let out = "";
      const timer = setTimeout(() => fail(new Error("Backend startup timed out.")), 15_000);
      child.stderr.on("data", chunk => { out += chunk; });
      child.stdout.on("data", chunk => {
        if (String(chunk).includes("backend listening")) {
          clearTimeout(timer);
          done();
        }
      });
      child.once("exit", code => { clearTimeout(timer); fail(new Error(`Backend exited (${code}): ${out}`)); });
    });
    return { child, base: `http://127.0.0.1:${port}` };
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
    function account(name: string) {
      const email = name + "@example.invalid";
      const created = seed.adminCreateUser(email, password, null, "registered", "free", "user");
      assert.ok(created.ok);
      const loggedIn = seed.login(email, password);
      assert.ok(loggedIn.ok && loggedIn.value.session);
      return { id: created.value.id, token: loggedIn.value.session.sessionToken, email };
    }
    const first = account("phase02-first");
    const other = account("phase02-other");
    const removed = account("phase02-removed");
    await repo.saveState(seed.snapshotState());
    const a = await start("phase02-a");
    const b = await start("phase02-b");

    assert.equal((await request(a.base, "/account/privacy", first.token, { analyticsConsent: true })).status, 200);
    assert.equal((await request(b.base, "/account/privacy", first.token, { analyticsConsent: false })).status, 503);
    assert.equal((await request(b.base, "/account/privacy", other.token, { analyticsConsent: true })).status, 200,
      "A stale account write must not poison the next unrelated operation.");
    assert.equal((await request(b.base, "/account/privacy", first.token)).body.analyticsConsent, true);
    const firstResult = await repo.loadState();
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
      dependent = request(b.base, "/account/privacy", first.token, { analyticsConsent: true });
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
    const concurrent = await repo.loadState();
    assert.equal(concurrent.users.find(row => row.id === first.id)?.phoneE164, "+15550100100");
    assert.equal(concurrent.users.find(row => row.id === other.id)?.plusData?.analyticsConsent, false);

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
  } finally {
    await Promise.all(children.map(stop));
    await pool.end();
    await rm(dir, { recursive: true, force: true });
  }
}

void run().then(() => console.log("PASS: Phase 02 production multi-writer auth recovery."), error => {
  console.error(error);
  process.exitCode = 1;
});
