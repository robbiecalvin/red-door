// Test-only process controls. SQL and HTTP still run through the real backend.
const Module = require("node:module");
const http = require("node:http");
const listen = http.Server.prototype.listen;
http.Server.prototype.listen = function (port, callback, ...args) {
  if (port !== Number(process.env.PORT) || typeof callback !== "function") {
    return listen.call(this, port, callback, ...args);
  }
  return listen.call(this, 0, "127.0.0.1", function () {
    callback.call(this);
    process.send({ event: "listening", port: this.address().port });
  });
};
const load = Module._load;
let controls = {};
let releaseLoad;
process.on("message", message => {
  if (message.configure) {
    controls = message.configure;
    process.send({ event: "configured" });
  }
  if (message.releaseLoad) releaseLoad?.();
});
Module._load = function (request, ...args) {
  const source = load.call(this, request, ...args);
  if (request.endsWith("/services/authPersistence")) return {
    ...source, createAuthPersistence(...params) {
      const coordinator = source.createAuthPersistence(...params);
      return { ...coordinator, enqueue(state) {
        coordinator.enqueue(state);
        if (controls.observe) process.send({ event: "queued" });
      } };
    }
  };
  if (!request.endsWith("/repositories/postgresAuthStateRepository")) return source;
  return { ...source, createPostgresAuthStateRepository(...params) {
    const repo = source.createPostgresAuthStateRepository(...params);
    return {
      async loadState() {
        if (controls.pauseLoad) {
          controls.pauseLoad = false;
          const held = new Promise(resolve => { releaseLoad = resolve; });
          process.send({ event: "loading" });
          await held;
        }
        if (controls.failLoad) throw new Error("Synthetic read failure.");
        return repo.loadState();
      },
      async saveState(...input) {
        const fault = controls.saveFault;
        delete controls.saveFault;
        if (fault === "before") throw new Error("Synthetic pre-commit failure.");
        await repo.saveState(...input);
        if (fault === "after") throw new Error("Synthetic unknown commit outcome.");
      }
    };
  } };
};
