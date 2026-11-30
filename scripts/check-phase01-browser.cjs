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
    server: { host: "127.0.0.1", port: 0, watch: { ignored: ["**/dist/**", "**/dist-google-play/**"] } },
    plugins: [{
      name: "phase-01-browser-fixture",
      configureServer(vite) {
        vite.middlewares.use("/phase-01-fixture", async (_req, res, next) => {
          try {
            const html = await vite.transformIndexHtml("/phase-01-fixture", `
              <!doctype html><div id="root"></div>
              <script type="module" src="/tests/fixtures/phase01Browser.tsx"></script>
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
    page.on("pageerror", error => console.error(error));
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/phase-01-fixture`);
    await page.waitForFunction(() => Boolean(window.phase01));
    const photo = page.locator('input[capture][accept="image/*"]');
    const file = { name: "fixture.png", mimeType: "image/png", buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7ep1sAAAAASUVORK5CYII=", "base64"
    ) };
    await photo.setInputFiles(file);
    await page.getByAltText("Photo to send").waitFor();
    assert.equal(await page.evaluate(() => window.phase01.uploads), 0);
    await page.getByRole("button", { name: "Discard" }).click();
    assert.equal(await page.evaluate(() => window.phase01.uploads), 0);
    await photo.setInputFiles(file);
    await page.getByRole("button", { name: "Send photo" }).click();
    await page.waitForFunction(() => window.phase01.sends === 1);

    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("button", { name: "Record Video" }).click();
    await page.getByRole("button", { name: "Stop Video" }).waitFor();
    await page.evaluate(() => window.phase01.unmount());
    await page.waitForFunction(() => window.phase01.stops === 1);
    assert.equal(await page.evaluate(() => window.phase01.sends), 1);
    await page.evaluate(() => window.phase01.checkLocalStorage());
    await page.evaluate(() => window.phase01.checkVenueExpiry());
    await page.evaluate(() => window.phase01.checkPushLogout());
    let previewRequests = 0;
    let requestConsent;
    await page.route("**/fixture/adult-library/previews", route => {
      previewRequests++;
      requestConsent = route.request().headers()["x-explicit-content-consent"];
      return route.fulfill({ json: { videos: [] } });
    });
    await page.evaluate(() => window.phase01.mountPreviews());
    const show = page.getByRole("button", { name: "Show explicit previews" });
    await show.waitFor();
    assert.equal(previewRequests, 0);
    await show.click();
    await page.getByText("No video previews are available yet.").waitFor();
    assert.equal(previewRequests, 1);
    assert.equal(requestConsent, "show");
    await page.getByRole("button", { name: "Hide explicit previews" }).click();
    await show.waitFor();
    const auth = await browser.newPage();
    let queriedSession = false;
    await auth.route("**/fixture/**", route => {
      if (new URL(route.request().url()).pathname.endsWith("/session")) queriedSession = true;
      return route.fulfill({ status: 404, json: {} });
    });
    await auth.goto(`http://127.0.0.1:${server.httpServer.address().port}/phase-01-fixture?authFixture=1&st=fixture-token`);
    await auth.waitForURL(url => url.searchParams.has("authFixture") && !url.searchParams.has("st"));
    assert.equal(queriedSession, false);
    assert.equal(await auth.evaluate(() => localStorage.getItem("reddoor_session_token")), null);
    const sessionPage = await browser.newPage();
    sessionPage.on("pageerror", error => console.error(error));
    const token = "browser-fixture-session";
    const session = { sessionToken: token, userType: "guest", tier: "free", role: "user", mode: "cruise",
      ageVerified: true, expiresAtMs: Date.now() + 60_000, freePlus: true };
    await sessionPage.addInitScript(() => {
      Object.defineProperty(navigator.geolocation, "getCurrentPosition", {
        value: success => success({ coords: { latitude: 49.282734, longitude: -123.120735 } })
      });
    });
    let refresh;
    await sessionPage.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.hostname !== "127.0.0.1") return route.abort();
      if (url.pathname === "/fixture/session") {
        refresh = route;
        return;
      }
      if (["/fixture/session", "/fixture/auth/guest"].includes(url.pathname)) return route.fulfill({ json: { session } });
      if (url.pathname.startsWith("/fixture/")) return route.fulfill({ status: 404, json: {} });
      return route.continue();
    });
    await sessionPage.goto(`http://127.0.0.1:${server.httpServer.address().port}/phase-01-fixture?authFixture=1`);
    await sessionPage.getByRole("tab", { name: "Anon login" }).click();
    await sessionPage.getByRole("button", { name: "Create guest session" }).click();
    await sessionPage.getByRole("button", { name: "Open settings" }).click();
    await sessionPage.getByRole("tab", { name: "Privacy" }).click();
    assert.equal(await sessionPage.evaluate(() => localStorage.getItem("reddoor_travel_center")), null);
    const refreshRequested = sessionPage.waitForRequest(request => request.url().endsWith("/fixture/session"));
    await sessionPage.evaluate(() => window.dispatchEvent(new Event("rd:plus-changed")));
    await refreshRequested;
    await sessionPage.getByRole("button", { name: "LOGOUT" }).click();
    assert.ok(refresh);
    const response = sessionPage.waitForResponse(result => result.url().endsWith("/fixture/session"));
    await refresh.fulfill({ json: { session } });
    await response;
    await sessionPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await sessionPage.getByRole("button", { name: "Open settings" }).count(), 0);
    assert.equal(await sessionPage.evaluate(() => localStorage.getItem("reddoor_session_token")), null);
    const fixtureUrl = `http://127.0.0.1:${server.httpServer.address().port}/phase-01-fixture`;
    const adPage = await browser.newPage();
    const postings = ["A", "B"].map((letter, index) => ({ type: "ad", postingId: `fixture-${letter}`,
      authorUserId: letter, title: `Fixture ad ${letter}`, body: `Fixture body ${letter}`, createdAtMs: index + 1 }));
    let pendingA;
    let submittedReport;
    await adPage.route("**/fixture/**", route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/fixture/public-postings") return route.fulfill({ json: { postings: url.searchParams.get("type") === "ad" ? postings : [] } });
      if (url.pathname === "/fixture/profile/public") return route.fulfill({ json: { profiles: [] } });
      if (url.pathname === "/fixture/cruise-spots") return route.fulfill({ json: { spots: [] } });
      if (url.pathname.endsWith("/event/invites")) return route.fulfill({ json: { postings: [] } });
      if (url.pathname === "/fixture/chat/messages") {
        if (url.searchParams.get("otherKey") === "user:A" && !pendingA) { pendingA = route; return; }
        return route.fulfill({ json: { messages: url.searchParams.get("otherKey") === "user:B" ? [{
          messageId: "b", fromKey: "user:B", toKey: "user:viewer", chatKind: "cruise", text: "Fresh conversation B", createdAtMs: 1
        }] : [] } });
      }
      if (url.pathname === "/fixture/report/user") { submittedReport = route; return; }
      return route.fulfill({ json: { presence: [], blocked: [], favorites: [], threads: [], postings: [] } });
    });
    await adPage.goto(fixtureUrl + "?surface=ads");
    await adPage.getByText("Fixture body A").waitFor();
    await adPage.getByRole("button", { name: /Fixture ad B/i }).click();
    await adPage.getByText("Fresh conversation B").waitFor();
    assert.ok(pendingA);
    const oldHistory = adPage.waitForResponse(response => new URL(response.url()).searchParams.get("otherKey") === "user:A");
    await pendingA.fulfill({ json: { messages: [{ messageId: "a", fromKey: "user:A", toKey: "user:viewer",
      chatKind: "cruise", text: "Delayed conversation A", createdAtMs: 1 }] } });
    await oldHistory;
    await adPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await adPage.getByText("Delayed conversation A").count(), 0);
    assert.equal(await adPage.getByText("Fresh conversation B").count(), 1);
    adPage.on("dialog", dialog => dialog.accept("Synthetic report reason"));
    const reportRequest = adPage.waitForRequest(request => request.url().endsWith("/fixture/report/user"));
    await adPage.getByRole("button", { name: "REPORT", exact: true }).click();
    assert.deepEqual((await reportRequest).postDataJSON(), { targetKey: "user:B", reason: "Ad fixture-B: Synthetic report reason" });
    assert.equal(await adPage.getByText("Thanks. Report logged for admin review.").count(), 0);
    await submittedReport.fulfill({ status: 503, json: { message: "Fixture report unavailable" } });
    await adPage.getByText("Fixture report unavailable").waitFor();
    assert.equal(await adPage.getByText("Thanks. Report logged for admin review.").count(), 0);

    const acceptedReport = adPage.waitForRequest(request => request.url().endsWith("/fixture/report/user"));
    await adPage.getByRole("button", { name: "REPORT", exact: true }).click();
    await acceptedReport;
    await submittedReport.fulfill({ json: { report: { reportId: "fixture-report" } } });
    await adPage.getByText("Thanks. Report logged for admin review.").waitFor();

    const discovery = await browser.newPage();
    await discovery.clock.install();
    await discovery.addInitScript(() => {
      Object.defineProperty(navigator.geolocation, "getCurrentPosition", {
        value: success => { window.finishFixtureGps = success; }
      });
      localStorage.setItem("reddoor_travel_center", JSON.stringify({ enabled: true, lat: 11.123456, lng: 22.123456 }));
    });
    let pendingPresence;
    let freshPresence = false;
    let blockReads = 0;
    const publishedPositions = [];
    const profile = { userId: "peer", displayName: "Fixture neighbour", age: 25, stats: {}, bio: "" };
    await discovery.route("**/fixture/**", route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/fixture/profile/public") return route.fulfill({ json: { profiles: [profile] } });
      if (url.pathname === "/fixture/blocked") {
        blockReads++;
        return blockReads === 1 ? route.fulfill({ json: { blocked: ["user:blocked"] } })
          : route.fulfill({ status: 503, json: { message: "Fixture blocks unavailable" } });
      }
      if (url.pathname === "/fixture/presence/active" && !pendingPresence) { pendingPresence = route; return; }
      if (url.pathname === "/fixture/presence/active" && freshPresence) return route.fulfill({ json: {
        presence: [{ key: "user:peer", userType: "registered", userId: "peer", lat: 49.29, lng: -123.12, updatedAtMs: Date.now() }]
      } });
      if (url.pathname === "/fixture/presence" && route.request().method() === "POST") publishedPositions.push(route.request().postDataJSON());
      return route.fulfill({ json: { presence: [], favorites: [], threads: [], spots: [], postings: [] } });
    });
    await discovery.goto(fixtureUrl + "?surface=discover");
    await discovery.waitForFunction(() => typeof window.finishFixtureGps === "function");
    assert.ok(pendingPresence);
    const published = discovery.waitForResponse(response => response.url().endsWith("/fixture/presence"));
    await discovery.evaluate(() => {
      window.dispatchEvent(new CustomEvent("rd:presence-removed", { detail: { key: "user:peer" } }));
      localStorage.setItem("reddoor_travel_selection_v2:viewer", JSON.stringify({ enabled: true, lat: 49.28, lng: -123.12 }));
      window.finishFixtureGps({ coords: { latitude: 43.123456, longitude: -80.123456 } });
    });
    const presenceResponse = discovery.waitForResponse(response => response.url().endsWith("/fixture/presence/active"));
    await pendingPresence.fulfill({ json: { presence: [{ key: "user:peer", userType: "registered", userId: "peer",
      lat: 49.29, lng: -123.12, updatedAtMs: Date.now() }] } });
    await presenceResponse;
    await published;
    assert.ok(publishedPositions.length);
    assert.ok(publishedPositions.every(point => point.lat === 49.28 && point.lng === -123.12));
    assert.equal(await discovery.getByText("Fixture neighbour").count(), 0);
    freshPresence = true;
    await discovery.clock.fastForward(8000);
    await discovery.getByText("Fixture neighbour").waitFor();
    const blockPage = await browser.newPage();
    let blockRefreshes = 0;
    await blockPage.route("**/fixture/**", route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/fixture/profile/public") return route.fulfill({ json: { profiles: [profile, {
        ...profile, userId: "blocked", displayName: "Blocked fixture member"
      }] } });
      if (url.pathname === "/fixture/blocked") {
        blockRefreshes++;
        return blockRefreshes === 1 ? route.fulfill({ json: { blocked: ["user:blocked"] } })
          : route.fulfill({ status: 503, json: { message: "Fixture unavailable" } });
      }
      return route.fulfill({ json: { presence: [], favorites: [], threads: [], spots: [], postings: [] } });
    });
    const loadedBlocks = blockPage.waitForResponse(response => response.url().endsWith("/fixture/blocked"));
    await blockPage.goto(fixtureUrl + "?surface=discover&all=1");
    await loadedBlocks;
    await blockPage.getByText("Fixture neighbour").waitFor();
    assert.equal(await blockPage.getByText("Blocked fixture member").count(), 0);
    const failedRefresh = blockPage.waitForResponse(response => response.url().endsWith("/fixture/blocked") && response.status() === 503);
    await blockPage.evaluate(() => window.dispatchEvent(new Event("rd:member-updated")));
    await failedRefresh;
    await blockPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await blockPage.getByText("Blocked fixture member").count(), 0);
    console.log("PASS: camera preview, discard, send confirmation, recording cleanup, demo storage, push logout, explicit preview consent, URL token rejection, GPS storage, stale session refresh, stale ad history, report rejection, failed block refresh, stale presence and delayed GPS");
  } finally {
    await browser?.close();
    await server.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
