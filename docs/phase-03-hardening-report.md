# Badehaus X Phase 03 implementation and verification

November 30, 2026 · Authentication and account lifecycle

Phase 03 began on `hardening/phase-03` from Phase 02 closure checkpoint `5c3653e`. All 12 assigned findings were reviewed against current source and the repository-local evidence. Three were already repaired in Phases 01 and 02. Nine required Phase 03 changes.

| Finding | Disposition and regression evidence |
| --- | --- |
| B016 | Previously implemented in Phase 02. The PostgreSQL fixture verifies explicit retry after a pre-commit reset failure, consumption after a successful commit with a lost acknowledgment, credential replacement, session revocation and restart recovery. |
| B024 | Fixed. Startup and periodic maintenance prune expired auth sessions in one batch, even when tokens are never reused. A clock-controlled service test verifies the expiry boundary and keeps the active session. PostgreSQL removes a seeded unpresented token. |
| B028 | Previously fixed in Phase 01. The nonce ceiling, expiry, capacity recovery and HTTP 429 code remain covered. |
| B030 | Fixed. Google certificate retrieval and unexpected verifier failures return a redacted HTTP 503 with `SERVICE_UNAVAILABLE`. Rejected credentials return HTTP 401 with `INVALID_GOOGLE_CREDENTIAL`. Both HTTP routes and the signed-token verifier are tested with local stubs. |
| B031 | Previously fixed in Phase 01. The SMTP smoke test still verifies web-provisioned administrators must prove email ownership before signing in. |
| B074 | Fixed. The gateway sends the structured session error before closing an expired socket and suppresses the protected broadcast. The WebSocket test verifies both the frame and closure. |
| B086 | Fixed. Account deletion removes pending automated replies, progress and legacy intent records for either participant, in the same community-state transaction as inbox erasure. Queued work cannot reinsert erased progress. Service and PostgreSQL tests preserve unrelated work. |
| F006 | Fixed. Password recovery closes its active completion scope immediately on dismissal and on unmount. Replacing a reset token mounts a fresh flow. Chromium verifies that a delayed dismissed reset cannot invoke the sign-out callback and that the active reset still completes. |
| F008 | Fixed. Profile readiness is derived per authenticated session before rendering the app. A failed profile check keeps setup gated and offers a retry. Chromium holds, fails and retries the lookup. |
| F020 | Fixed. A failed Google challenge request shows Retry. A disabled provider response hides the control. Chromium verifies both states. |
| F032 | Fixed. The pending admin placement retains the created account ID across a profile-write failure. Chromium verifies one account creation and two writes to the same profile. |
| F045 | Fixed. Opening a socket preserves reconnect backoff. An explicit authentication acknowledgment resets it. A clock-controlled Chromium test verifies the increasing delay and the reset. |

## Remaining gates

Phase 03 stops at independent review. Hosted LiveKit revocation verification remains outstanding. Obtain authorization for legacy production privacy migration and backup handling, then independently verify mandatory compliance, including B006 and B039. Owner acceptance applies only to discretionary residual risks. B013 and B053 remain Phase 05 follow-ups. The PostgreSQL fixture uses isolated state and synthetic accounts.

## Validation

| Check | Result |
| --- | --- |
| `npm test -- --coverage=false tests/authService.test.ts tests/googleSignIn.test.ts tests/customerAutoReplies.test.ts` | 61 targeted tests passed in three suites. |
| `PHASE02_FIXTURE_DATABASE=<disposable-loopback-url> node --import tsx tests/fixtures/phase02AuthConflict.ts` | Passed on PostgreSQL 17. The fixture covered independent writers, coordinator recovery, account deletion, orphan sessions, startup session pruning and durable automated-reply erasure. |
| `CHROMIUM_PATH=<local-Chrome> node scripts/check-phase03-browser.cjs` | Five browser regressions passed with intercepted endpoints and a controlled socket clock. |
| `npm run test:coverage` | 432 tests passed across 51 suites. All coverage thresholds passed. |
| `npm run typecheck` | Passed. |
| `npm run build` and the Google Play build with inert endpoints | Passed. The existing asset and chunk-size warnings remain. |
| `npm audit --audit-level=low --fetch-retries=0` | Zero vulnerabilities reported. |
| `git diff --check` and findings register checks | Passed. All 179 master findings and nine Phase 02 review entries remain present. |

The browser fixture distinguishes the profile-status lookup from top-bar avatar loading. Avatar loading now waits until the profile gate is ready.
