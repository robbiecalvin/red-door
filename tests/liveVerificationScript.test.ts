import { spawnSync } from "node:child_process";
import path from "node:path";

it.each([
  ["denied", "LiveKit rejected the initial join. The room closure check is inconclusive."],
  ["premature-close", "Inconclusive signaling viewer disconnected before room closure."]
])("fails safely when the initial LiveKit join is %s", (mode, diagnostic) => {
  const script = path.resolve(__dirname, "../scripts/check-livekit-room-close.cjs");
  const fixture = String.raw`
    const Module = require("node:module"), { EventEmitter } = require("node:events");
    const mode = process.argv[1], script = process.argv[2];
    const load = Module._load;
    let viewer;
    class Socket extends EventEmitter {
      static OPEN = 1;
      constructor() {
        super(); viewer = this; this.readyState = 1;
        queueMicrotask(() => {
          if (mode === "denied") this.emit("unexpected-response", {}, { statusCode: 403, resume() {} });
          else this.emit("message", Buffer.alloc(0));
        });
      }
      terminate() { this.readyState = 3; this.emit("close"); }
    }
    Module._load = function (request, ...args) {
      if (request === "ws") return Socket;
      if (request === "@livekit/protocol") return { SignalResponse: { fromBinary: () => ({ message: { case: "join" } }) } };
      if (request === "livekit-server-sdk") return {
        AccessToken: class { addGrant() {} async toJwt() { return "fixture"; } },
        RoomServiceClient: class {
          async createRoom() {}
          async listRooms() { return []; }
          async getParticipant() { viewer.terminate(); return { identity: "close-check" }; }
          async deleteRoom() { throw new Error("Room deletion must not begin before confirmed admission"); }
        }
      };
      return load.call(this, request, ...args);
    };
    require(script);
  `;
  const result = spawnSync(process.execPath, ["-e", fixture, mode, script], {
    env: { ...process.env, LIVEKIT_URL: "ws://127.0.0.1:7880", LIVEKIT_API_KEY: "fixture", LIVEKIT_API_SECRET: "fixture" },
    encoding: "utf8", timeout: 10_000
  });
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr.trim()).toBe(diagnostic);
});
