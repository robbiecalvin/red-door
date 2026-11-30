// Loaded only by the isolated API smoke child process.
const Module = require("node:module");
const load = Module._load;
const holds = new Map();
process.on("message", message => {
  if (message?.hold) {
    holds.set(message.hold, {});
    process.send({ armed: message.hold });
  }
  if (message?.release) holds.get(message.release)?.release?.();
});

async function pause(kind) {
  const hold = holds.get(kind);
  if (!hold || hold.release) return;
  const pending = new Promise(resolve => { hold.release = resolve; });
  process.send({ pending: kind });
  await pending;
  holds.delete(kind);
}

const targets = {
  "/repositories/inMemoryProfileRepository": ["createInMemoryProfileRepository", "listAll", "presence"],
  "/routes/mediaReviewRoutes": ["installMediaReviewRoutes", "readApprovedPhoto", "album"]
};
Module._load = function (request, ...args) {
  const source = load.call(this, request, ...args);
  if (request.endsWith("/services/googleSignIn")) return {
    ...source, createGoogleSignIn: () => ({
      challenge: () => null,
      async verify(credential) {
        if (credential === "fixture-outage") throw new Error("Synthetic private provider detail.");
        return null;
      }
    })
  };
  if (request.endsWith("/repositories/communityRepository")) return {
    ...source, async createCommunityRepository(...params) {
      const repository = await source.createCommunityRepository(...params);
      return { ...repository, readSetting(key) {
        if (key === "favorites" && holds.delete("favorites-read-failure")) {
          return Promise.reject(new Error("Synthetic favorites read failure."));
        }
        return repository.readSetting(key);
      } };
    }
  };
  const target = Object.entries(targets).find(([suffix]) => request.endsWith(suffix))?.[1];
  if (!target) return source;
  const [factory, method, kind] = target;
  return { ...source, [factory](...params) {
    if (kind === "album") {
      const [app, deps] = params;
      params = [app, { ...deps, async read(key) {
        for (const status of [404, 500]) {
          const fixture = `review-storage-${status}`;
          if (!holds.delete(fixture)) continue;
          const { readPhotoResponse } = require("../../backend/src/services/authorizedRead.ts");
          return readPhotoResponse(new Response(null, { status }), () => true, 1024);
        }
        return deps.read(key);
      } }];
    }
    const instance = source[factory](...params);
    return { ...instance, async [method](...input) {
      const value = await instance[method](...input);
      await pause(kind);
      return value;
    } };
  } };
};
