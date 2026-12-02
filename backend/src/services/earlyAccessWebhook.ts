import type { EarlyAccessSignup } from "./earlyAccessService";

export type EarlyAccessWebhookPayload = Readonly<{
  name: string;
  email: string;
  membershipCode: string;
  createdAtMs: number;
  source: "red-door";
}>;

export type EarlyAccessWebhookDeps = Readonly<{
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}>;

export type EarlyAccessWebhook = Readonly<{
  isEnabled(): boolean;
  notifySignup(signup: EarlyAccessSignup): Promise<void>;
}>;

export function createEarlyAccessWebhook(
  webhookUrl: string | undefined,
  deps: EarlyAccessWebhookDeps = {}
): EarlyAccessWebhook {
  const normalizedUrl = typeof webhookUrl === "string" ? webhookUrl.trim() : "";
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 5_000;

  return {
    isEnabled(): boolean {
      return normalizedUrl.length > 0;
    },

    async notifySignup(signup: EarlyAccessSignup): Promise<void> {
      if (!normalizedUrl) return;
      const payload: EarlyAccessWebhookPayload = {
        name: signup.name,
        email: signup.email,
        membershipCode: signup.membershipCode,
        createdAtMs: signup.createdAtMs,
        source: "red-door"
      };
      let url = new URL(normalizedUrl);
      let method = "POST";
      const signal = AbortSignal.timeout(timeoutMs);
      for (let redirects = 0; redirects <= 5; redirects++) {
        if (url.protocol !== "https:" || url.username || url.password) {
          throw new Error("Early-access webhook requires HTTPS without URL credentials.");
        }
        const response = await fetchImpl(url.href, {
          method, signal, redirect: "manual",
          ...(method === "POST" ? {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(payload)
          } : {})
        });
        if (response.ok) return;
        const location = response.headers?.get("location");
        if (![301, 302, 303, 307, 308].includes(response.status) || !location) {
          throw new Error(`Google Sheets webhook failed with ${response.status}.`);
        }
        if ([301, 302, 303].includes(response.status)) method = "GET";
        url = new URL(location, url);
        await response.body?.cancel();
      }
      throw new Error("Google Sheets webhook redirected too many times.");
    }
  };
}
