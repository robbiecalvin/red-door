import { createEarlyAccessWebhook } from "../backend/src/services/earlyAccessWebhook";

describe("earlyAccessWebhook", () => {
  it("posts the expected payload to the configured webhook", async () => {
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => ""
    })) as unknown as typeof fetch;

    const webhook = createEarlyAccessWebhook("https://script.google.com/macros/s/test/exec", {
      fetchImpl,
      timeoutMs: 100
    });

    await webhook.notifySignup({
      name: "Robert Mitchell",
      email: "robert@example.com",
      membershipCode: "RED-1234ABCD",
      createdAtMs: 1_700_000_000_000
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://script.google.com/macros/s/test/exec",
      expect.objectContaining({
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Robert Mitchell",
          email: "robert@example.com",
          membershipCode: "RED-1234ABCD",
          createdAtMs: 1_700_000_000_000,
          source: "red-door"
        })
      })
    );
  });

  it("follows the HTTPS Apps Script response redirect without replaying signup data", async () => {
    const fetchImpl = jest.fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://script.googleusercontent.com/result" } }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    const webhook = createEarlyAccessWebhook("https://script.google.com/exec", { fetchImpl });
    await webhook.notifySignup({ name: "Fixture", email: "fixture@example.com", membershipCode: "RED-FIXTURE", createdAtMs: 1 });
    expect(fetchImpl.mock.calls[1]).toEqual(["https://script.googleusercontent.com/result", {
      method: "GET", redirect: "manual", signal: expect.any(AbortSignal)
    }]);
  });

  it("aborts a hanging delivery at the configured deadline", async () => {
    let observedSignal: AbortSignal | undefined;
    const fetchImpl = jest.fn((_url: string, init?: RequestInit) => {
      observedSignal = init?.signal as AbortSignal;
      return new Promise<Response>((_resolve, reject) => {
        observedSignal?.addEventListener("abort", () => reject(observedSignal?.reason), { once: true });
      });
    }) as unknown as typeof fetch;
    const webhook = createEarlyAccessWebhook("https://script.google.com/exec", { fetchImpl, timeoutMs: 10 });

    await expect(webhook.notifySignup({
      name: "Fixture", email: "fixture@example.com", membershipCode: "RED-FIXTURE", createdAtMs: 1
    })).rejects.toMatchObject({ name: "TimeoutError" });
    expect(observedSignal?.aborted).toBe(true);
  });

  it("requires HTTPS before sending a signup", async () => {
    const fetchImpl = jest.fn();
    const webhook = createEarlyAccessWebhook("http://local.invalid/exec", { fetchImpl });
    await expect(webhook.notifySignup({
      name: "Fixture", email: "fixture@example.com", membershipCode: "RED-FIXTURE", createdAtMs: 1
    })).rejects.toThrow(/requires HTTPS/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("does nothing when the webhook URL is not configured", async () => {
    const fetchImpl = jest.fn() as unknown as typeof fetch;
    const webhook = createEarlyAccessWebhook("", { fetchImpl });

    await webhook.notifySignup({
      name: "Robert Mitchell",
      email: "robert@example.com",
      membershipCode: "RED-1234ABCD",
      createdAtMs: 1_700_000_000_000
    });

    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
