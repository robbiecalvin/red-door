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
