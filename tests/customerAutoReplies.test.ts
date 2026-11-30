import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCommunityRepository } from "../backend/src/repositories/communityRepository";
import { createAuthService } from "../backend/src/services/authService";
import { createChatService, type ChatMessage } from "../backend/src/services/chatService";
import { createCustomerAutoReplies, eraseCustomerAutoReplyData } from "../backend/src/services/customerAutoReplies";

test("imported customers can follow up on a plan and stop after twelve incoming messages", async () => {
  const dir = await mkdtemp(join(tmpdir(), "customer-auto-replies-"));
  try {
    const storage = join(dir, "community.json");
    const auth = createAuthService({ jwtSecret: "automatic-reply-test", userStoreFilePath: join(dir, "users.json") });
    const regular = auth.adminCreateUser("sender@example.com", "Sender-test123!", null, "registered", "premium", "user");
    const imported = auth.adminCreateUser("recipient@example.com", "Recipient-test123!", null, "registered", "free", "user", {
      data: { customerImport: { sourceId: "import-1", completed: true, autoReplies: true, city: "Vancouver", neighbourhood: "West End", photoUrl: "https://example.com/profile.jpg" } },
    });
    if (!regular.ok || !imported.ok) throw new Error("Unable to create test members.");
    let time = 10_000;
    const chat = createChatService({ nowMs: () => time });
    const toKey = `user:${imported.value.id}`;
    const sender = { sessionToken: "sender", userId: regular.value.id, userType: "subscriber" as const,
      ageVerified: true, mode: "cruise" as const, tier: "premium" as const };
    const incoming = (text: string): ChatMessage => {
      const sent = chat.sendMessage(sender, { toKey, text, chatKind: "cruise" });
      if (!sent.ok) throw new Error(sent.error.message);
      return sent.value;
    };
    const options = { now: () => time, random: () => 0 };
    const initial = createCustomerAutoReplies(auth, chat, await createCommunityRepository(null, storage), options);
    const delivered: ChatMessage[] = [];
    const readEvents: number[] = [];
    const flush = (worker: typeof initial) => worker.drain(reply => { delivered.push(reply); }, () => { readEvents.push(time); });
    expect(imported.value.emailVerified).toBe(false);
    await initial.schedule(incoming("I live in Vancouver"));
    await initial.schedule(incoming("Hello"));
    time += 14_999;
    await flush(initial);
    expect(readEvents).toHaveLength(0);
    expect(delivered).toHaveLength(0);
    time++;
    await flush(initial);
    expect(readEvents).toEqual([time]);
    const read = chat.listMessages(sender, "cruise", toKey);
    if (!read.ok) throw new Error(read.error.message);
    expect(read.value.find(message => message.text === "Hello")?.readAtMs).toBe(time);
    expect(delivered).toHaveLength(0);
    const resumed = createCustomerAutoReplies(auth, chat, await createCommunityRepository(null, storage), options);
    time += 4_999;
    await flush(resumed);
    expect(delivered).toHaveLength(0);
    time++;
    await flush(resumed);
    expect(delivered[0].text).toMatch(/^(Hey 👋|Hey there|Hi!|Hey, how’s it going\?)$/);
    for (const question of ["Horny?", "Sup?", "Got pics?", "Location?", "Want to grab a coffee?", "Sounds good", "Pics?", "Are you free tonight?", "The weather is cold", "Thanks", "Hey"]) {
      await resumed.schedule(incoming(question));
    }
    time += 15_000;
    await flush(resumed);
    time += 5_000;
    await flush(resumed);
    expect(delivered).toHaveLength(9);
    expect(delivered[3].text).toBe("Photo: https://example.com/profile.jpg");
    expect(delivered[6].text).toMatch(/like to do|neighbourhood or a time/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("rechecks the recipient after reading queued reply state", async () => {
  const auth = createAuthService({ jwtSecret: "automatic-reply-test", initialState: { users: [], sessions: [] } });
  const sender = auth.adminCreateUser("queued-sender@example.com", "Sender-test123!", null, "registered", "premium", "user");
  const recipient = auth.adminCreateUser("queued-recipient@example.com", "Recipient-test123!", null, "registered", "free", "user", {
    data: { customerImport: { sourceId: "import-2", completed: true, autoReplies: true, city: "Vancouver" } }
  });
  if (!sender.ok || !recipient.ok) throw new Error("Unable to create test members.");

  const directory = await mkdtemp(join(tmpdir(), "queued-customer-reply-"));
  try {
    const repository = await createCommunityRepository(null, join(directory, "community.json"));
    let now = 10_000;
    let withdrawDuringRead = false;
    const chat = createChatService({ nowMs: () => now });
    const worker = createCustomerAutoReplies(auth, chat, {
      ...repository,
      async readSetting<T>(key: string) {
        const value = await repository.readSetting<T>(key);
        if (withdrawDuringRead && key === "customerAutoReplyWindow") {
          const user = auth.getUser(recipient.value.id)!;
          const settings = user.plusData?.customerImport;
          if (!settings) throw new Error("Expected fixture import settings");
          auth.updatePlus(user.id, { plusData: { ...user.plusData, customerImport: { ...settings, autoReplies: false } } });
        }
        return value;
      }
    }, { now: () => now, random: () => 0 });
    const sent = chat.sendMessage({
      sessionToken: "sender", userId: sender.value.id, userType: "subscriber", ageVerified: true, mode: "cruise", tier: "premium"
    }, { toKey: `user:${recipient.value.id}`, text: "Hello", chatKind: "cruise" });
    if (!sent.ok) throw new Error(sent.error.message);
    await worker.schedule(sent.value);

    const deliver = jest.fn();
    const markRead = jest.fn();
    now += 15_000;
    await worker.drain(deliver, markRead);
    expect(markRead).toHaveBeenCalledTimes(1);
    now += 5_000;
    withdrawDuringRead = true;
    await worker.drain(deliver, markRead);
    expect(auth.getUser(recipient.value.id)?.plusData?.customerImport?.autoReplies).toBe(false);
    expect(deliver).not.toHaveBeenCalled();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("deletion removes reply data for either participant and preserves unrelated work", () => {
  const received = "cruise::user:peer::user:target:target";
  const sent = "cruise::user:peer::user:target:peer";
  const unrelated = "cruise::user:other::user:target-similar:other";
  const settings = {
    customerAutoReplyQueue: [
      { key: received, fromKey: "user:peer", recipientId: "target" },
      { key: sent, fromKey: "user:target", recipientId: "peer" },
      { key: unrelated, fromKey: "user:target-similar", recipientId: "other" }
    ],
    customerAutoReplyWindow: { [received]: {}, [sent]: {}, [unrelated]: {} },
    customerAutoReplyIntents: { [received]: [], [sent]: [], [unrelated]: [] }
  };
  eraseCustomerAutoReplyData(settings, "target");
  expect(settings.customerAutoReplyQueue.map(job => job.key)).toEqual([unrelated]);
  expect(Object.keys(settings.customerAutoReplyWindow)).toEqual([unrelated]);
  expect(Object.keys(settings.customerAutoReplyIntents)).toEqual([unrelated]);
});
