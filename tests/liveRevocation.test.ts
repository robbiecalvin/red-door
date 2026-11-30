import express from "express";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { AccessToken, RoomServiceClient, TrackSource } from "livekit-server-sdk";
import { installLiveRoutes } from "../backend/src/routes/liveRoutes";
import type { Session } from "../backend/src/services/authService";

it("closes the provider room on block, refuses further watch access and retries a failed closure", async () => {
  const keys = ["LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET", "LIVE_BETA_ENABLED"] as const;
  const previous = keys.map(key => process.env[key]);
  Object.assign(process.env, { LIVEKIT_URL: "wss://fixture.invalid", LIVEKIT_API_KEY: "fixture",
    LIVEKIT_API_SECRET: "fixture-key", LIVE_BETA_ENABLED: "true" });
  const rooms = new Set<string>();
  jest.spyOn(RoomServiceClient.prototype, "listRooms").mockImplementation(async () => [...rooms].map(name => ({ name })) as never);
  jest.spyOn(RoomServiceClient.prototype, "createRoom").mockImplementation(async args => {
    rooms.add(args.name);
    return { name: args.name } as never;
  });
  jest.spyOn(RoomServiceClient.prototype, "listParticipants").mockResolvedValue([
    { identity: "host", tracks: [{ source: TrackSource.CAMERA, muted: false }] }
  ] as never);
  const close = jest.spyOn(RoomServiceClient.prototype, "deleteRoom").mockImplementation(async name => { rooms.delete(name); });
  const sign = jest.spyOn(AccessToken.prototype, "toJwt").mockResolvedValue("synthetic-credential");
  const callbacks: Array<() => void> = [];
  const interval = jest.spyOn(global, "setInterval").mockImplementation((handler: () => void) => {
    callbacks.push(handler);
    return { unref() { return this; } } as NodeJS.Timeout;
  });
  let blocked = false;
  const app = express();
  const live = installLiveRoutes(app, {
    session: req => ({ userId: req.get("fixture-user"), sessionToken: req.get("fixture-user") } as Session),
    admin: () => null, eligible: () => true, discoverable: () => true,
    blocked: () => blocked, name: async () => "Fixture host", report: async () => "fixture-report"
  });
  interval.mockRestore();
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const request = (route: string, user: string) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${route}`, {
    method: "POST", headers: { "fixture-user": user, connection: "close" }
  });
  try {
    const started = await request("/live", "host");
    expect(started.status).toBe(201);
    const { id } = await started.json();
    callbacks[0]();
    await new Promise<void>(resolve => setImmediate(resolve));
    let release!: (token: string) => void;
    let entered!: () => void;
    const signing = new Promise<void>(resolve => { entered = resolve; });
    sign.mockImplementationOnce(() => new Promise(resolve => { release = resolve; entered(); }));
    const stale = request(`/live/${id}/watch`, "viewer");
    await signing;
    let releaseNew!: (token: string) => void;
    let enteredNew!: () => void;
    const signingNew = new Promise<void>(resolve => { enteredNew = resolve; });
    sign.mockImplementationOnce(() => new Promise(resolve => { releaseNew = resolve; enteredNew(); }));
    const newer = request(`/live/${id}/watch`, "viewer");
    await signingNew;
    release("fixture-stale");
    expect((await stale).status).toBe(404);
    releaseNew("fixture-newer");
    expect(await (await newer).json()).toMatchObject({ token: "fixture-newer" });
    const watch = await request(`/live/${id}/watch`, "viewer");
    expect(watch.status).toBe(200);
    await watch.json();
    blocked = true;
    close.mockRejectedValueOnce(new Error("fixture provider outage"));
    await expect(live.revokeBlockedViewers("host", "viewer")).rejects.toThrow("fixture provider outage");
    expect((await request(`/live/${id}/watch`, "viewer")).status).toBe(404);
    await live.revokeBlockedViewers("host", "viewer");
    expect(rooms.has(id)).toBe(false);
    expect(close.mock.calls).toEqual([[id], [id]]);
    expect((await request(`/live/${id}/watch`, "viewer")).status).toBe(404);
  } finally {
    await live.shutdown();
    await new Promise<void>(resolve => server.close(() => resolve()));
    jest.restoreAllMocks();
    keys.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index];
    });
  }
});
