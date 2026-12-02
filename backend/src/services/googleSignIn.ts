import { randomUUID } from "node:crypto";
import { OAuth2Client } from "google-auth-library";
import type { GoogleIdentity } from "./authService";

const maxOutstandingChallenges = 10_000;
const challengeLifetimeMs = 15 * 60 * 1000;

export function createGoogleSignIn(clientId: string) {
  const google = new OAuth2Client({ transporterOptions: { timeout: 5000 } });
  const challenges = new Map<string, number>();

  return {
    challenge() {
      const now = Date.now();
      for (const [nonce, expiresAt] of challenges) {
        if (expiresAt > now) break;
        challenges.delete(nonce);
      }
      if (challenges.size >= maxOutstandingChallenges) return null;
      const nonce = randomUUID();
      challenges.set(nonce, now + challengeLifetimeMs);
      return { clientId, nonce };
    },
    async verify(credential: unknown, nonce: unknown): Promise<GoogleIdentity | null> {
      if (typeof credential !== "string" || typeof nonce !== "string" ||
        (challenges.get(nonce) ?? 0) <= Date.now()) return null;

      if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(credential)) return null;
      // Fetching signing material is a provider operation. Token validation
      // is local and must not turn a rejected credential into an outage.
      const { certs } = await google.getFederatedSignonCertsAsync();
      let ticket;
      try {
        ticket = await google.verifySignedJwtWithCertsAsync(credential, certs, clientId,
          ["accounts.google.com", "https://accounts.google.com", google.universeDomain]);
      } catch (error) {
        if (error instanceof SyntaxError || (error instanceof Error &&
          /^(Can't parse token (envelope|payload)|No pem found|Invalid token signature|No (issue|expiration) time|iat field|exp field|Expiration time|Token used|Invalid issuer|Wrong recipient|"ES256" signatures must be "64" bytes)/.test(error.message))) return null;
        throw error;
      }
      const claims = ticket.getPayload();
      if (!claims || !("nonce" in claims) || claims.nonce !== nonce ||
        claims.email_verified !== true || typeof claims.email !== "string" ||
        typeof claims.sub !== "string" || !claims.sub ||
        (challenges.get(nonce) ?? 0) <= Date.now()) return null;

      // Google can verify current ownership for Gmail and managed Workspace addresses.
      const email = claims.email.toLowerCase();
      const domain = email.split("@")[1];
      if (!domain || (domain !== "gmail.com" && claims.hd?.toLowerCase() !== domain)) return null;
      challenges.delete(nonce);
      return { email, subject: claims.sub };
    }
  };
}
