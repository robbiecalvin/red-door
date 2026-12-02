const assert = require("node:assert/strict");
const { chromium } = require("playwright-core");

async function main() {
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: false,
    define: { __DUALMODE_API_BASE_PATH__: JSON.stringify("/fixture") },
    esbuild: { jsx: "automatic" },
    optimizeDeps: {
      noDiscovery: true,
      include: ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime", "maplibre-gl", "livekit-client"]
    },
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**/dist/**", "**/dist-google-play/**"] } },
    plugins: [{
      name: "phase-03-browser-fixture",
      configureServer(vite) {
        vite.middlewares.use("/phase-03-fixture", async (_req, res, next) => {
          try {
            const html = await vite.transformIndexHtml("/phase-03-fixture", `
              <!doctype html><div id="root"></div>
              <script type="module" src="/tests/fixtures/phase03Browser.tsx"></script>
            `);
            res.setHeader("Content-Type", "text/html").end(html);
          } catch (error) { next(error); }
        });
      }
    }]
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    page.on("pageerror", error => console.error(error));
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/phase-03-fixture`);
    await page.waitForFunction(() => Boolean(window.phase03));
    await page.evaluate(() => window.phase03.mountRecovery());
    await page.getByRole("textbox", { name: "New password" }).or(page.locator('input[type="password"]')).first().fill("Fixture-password123!");
    await page.getByRole("button", { name: "Update password" }).click();
    await page.waitForFunction(() => window.phase03.resetPending);
    await page.locator('input[type="password"]').press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.evaluate(() => window.phase03.finishReset());
    assert.equal(await page.evaluate(() => window.phase03.resetCompleted), 0);
    await page.evaluate(() => { window.phase03.resetPending = false; window.phase03.mountRecovery(); });
    await page.locator('input[type="password"]').fill("Fixture-password123!");
    await page.getByRole("button", { name: "Update password" }).click();
    await page.waitForFunction(() => window.phase03.resetPending);
    await page.evaluate(() => window.phase03.finishReset());
    await page.waitForFunction(() => window.phase03.resetCompleted === 1);

    let challenges = 0;
    await page.route("**/fixture/auth/google/challenge", route => {
      challenges++;
      return route.fulfill({ status: challenges === 1 ? 503 : 404, json: { message: "Fixture unavailable" } });
    });
    await page.evaluate(() => window.phase03.mountGoogle());
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await page.getByRole("button", { name: "Retry", exact: true }).waitFor({ state: "hidden" });
    assert.equal(challenges, 2);

    const session = { sessionToken: "fixture", userId: "fixture", userType: "registered", ageVerified: true,
      mode: "cruise", tier: "free", role: "user", hybridOptIn: false, expiresAtMs: Date.now() + 60000, freePlus: true };
    await page.route("**/fixture/**", route => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/fixture/session") return route.fulfill({ json: { session } });
      return route.fulfill({ status: 404, json: { code: "FIXTURE", message: "Fixture route unavailable" } });
    });
    let profiles = 0;
    let releaseProfile;
    const heldProfile = new Promise(resolve => { releaseProfile = resolve; });
    await page.route("**/fixture/profile/me", async route => {
      if (++profiles === 1) {
        await heldProfile;
        return route.fulfill({ status: 503, json: { code: "STORAGE_ERROR", message: "Profile temporarily unavailable" } });
      }
      return route.fulfill({ json: { profile: { displayName: "Fixture member", age: 25, galleryMediaIds: [], stats: {} } } });
    });
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, route => route.abort());
    const getProfile = page.waitForRequest("**/fixture/profile/me");
    await page.evaluate(() => { localStorage.setItem("reddoor_session_token", "fixture"); window.phase03.mountApp(); });
    await getProfile;
    await page.getByText("Checking profile status...").waitFor();
    assert.equal(await page.locator('section[aria-label="Complete your profile"]').count(), 1);
    assert.ok(releaseProfile);
    releaseProfile();
    await page.getByText("Profile temporarily unavailable", { exact: true }).first().waitFor();
    await page.getByRole("button", { name: "Retry profile check" }).click();
    await page.locator('section[aria-label="Complete your profile"]').waitFor({ state: "hidden" });
    assert.ok(profiles >= 2);

    let accountCreates = 0;
    let profileWrites = 0;
    await page.route("**/fixture/admin/users/create", route => {
      accountCreates++;
      return route.fulfill({ status: 201, json: { user: { id: "placement-fixture" } } });
    });
    await page.route("**/fixture/admin/profiles/placement-fixture", route => {
      profileWrites++;
      return route.fulfill(profileWrites === 1
        ? { status: 503, json: { message: "Fixture profile write failed" } }
        : { json: { profile: {} } });
    });
    await page.evaluate(() => {
      Object.defineProperty(navigator.geolocation, "getCurrentPosition", {
        value: callback => callback({ coords: { latitude: 49.28, longitude: -123.12 } })
      });
      window.phase03.mountAdmin();
    });
    await page.getByRole("tab", { name: "Privacy" }).click();
    await page.getByPlaceholder("user@example.com").fill("placement@example.invalid");
    await page.getByPlaceholder("password123").fill("Fixture-password123!");
    await page.getByText("Display Name", { exact: true }).last().locator("..").locator("input").fill("Placement fixture");
    await page.getByRole("button", { name: "Create user & position on map" }).click();
    const confirm = page.getByRole("button", { name: "Confirm placement & create user" });
    await confirm.click();
    await page.getByText("Fixture profile write failed", { exact: true }).first().waitFor();
    await confirm.click();
    await page.getByText("User and profile created successfully.", { exact: false }).waitFor();
    assert.deepEqual([accountCreates, profileWrites], [1, 2]);

    const live = await browser.newPage();
    live.on("pageerror", error => console.error(error));
    await live.clock.install();
    await live.addInitScript(() => {
      window.fixtureSockets = [];
      const NativeWebSocket = window.WebSocket;
      window.WebSocket = class {
        constructor(url, protocols) {
          if (new URL(url, location.href).pathname !== "/ws") return new NativeWebSocket(url, protocols);
          window.fixtureSockets.push(this);
        }
        send() {}
        close() { this.onclose?.(); }
      };
    });
    await live.goto(`http://127.0.0.1:${server.httpServer.address().port}/phase-03-fixture`);
    await live.waitForFunction(() => Boolean(window.phase03));
    await live.evaluate(() => window.phase03.mountLive());
    await live.waitForFunction(() => window.fixtureSockets.length === 1);
    const closeSocket = index => live.evaluate(index => {
      const socket = window.fixtureSockets[index];
      socket.onopen();
      socket.onclose();
    }, index);
    await closeSocket(0);
    await live.clock.runFor(1100);
    assert.equal(await live.evaluate(() => window.fixtureSockets.length), 2);
    await closeSocket(1);
    await live.clock.runFor(1200);
    assert.equal(await live.evaluate(() => window.fixtureSockets.length), 2);
    await live.clock.runFor(1000);
    assert.equal(await live.evaluate(() => window.fixtureSockets.length), 3);
    await live.evaluate(() => {
      const socket = window.fixtureSockets[2];
      socket.onopen();
      socket.onmessage({ data: JSON.stringify({ type: "auth_ok", payload: {} }) });
      socket.onclose();
    });
    await live.clock.runFor(1100);
    assert.equal(await live.evaluate(() => window.fixtureSockets.length), 4);
    console.log("PASS: Phase 03 browser recovery, Google retry, profile gate, placement retry and socket backoff.");
  } finally {
    await browser?.close();
    await server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
