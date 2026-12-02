import { readPhotoResponse, readWhileAuthorized } from "../backend/src/services/authorizedRead";

it("discards private photo bytes when album authorization is withdrawn during storage I/O", async () => {
  let allowed = true;
  let finish!: (value: Buffer) => void;
  const storage = new Promise<Buffer>(resolve => { finish = resolve; });
  const reading = readWhileAuthorized(() => storage, () => allowed);
  allowed = false;
  finish(Buffer.from("fixture photo"));
  await expect(reading).resolves.toBeUndefined();
});

it("does not read private bytes after authorization has already expired", async () => {
  const read = jest.fn().mockResolvedValue(Buffer.from("fixture photo"));
  await expect(readWhileAuthorized(read, () => false)).resolves.toBeUndefined();
  expect(read).not.toHaveBeenCalled();
});

it("discards an oversized provider photo before returning its bytes", async () => {
  await expect(readPhotoResponse(new Response("fixture"), () => true, 4)).resolves.toBeNull();
});

it("cancels a pending stream when authorization is revoked before its next chunk", async () => {
  let allowed = true;
  const cancel = jest.fn();
  let release!: () => void;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      return new Promise<void>(resolve => {
        release = () => { controller.enqueue(Buffer.from("fixture")); resolve(); };
      });
    },
    cancel
  }, { highWaterMark: 0 });
  const pending = readPhotoResponse(new Response(stream), () => allowed, 100);
  await Promise.resolve();
  expect(release).toBeDefined();
  allowed = false;
  release();
  await expect(pending).resolves.toBeNull();
  expect(cancel).toHaveBeenCalledTimes(1);
});

it("returns authorized bytes and separately reports a stream failure with a safe diagnostic", async () => {
  await expect(readPhotoResponse(new Response("fixture"), () => true, 100)).resolves.toEqual(Buffer.from("fixture"));
  const failed = new Response(new ReadableStream({ pull() { throw new Error("synthetic provider URL"); } }));
  await expect(readPhotoResponse(failed, () => true, 100)).rejects.toThrow(/^Private photo provider stream failed\.$/);
});
