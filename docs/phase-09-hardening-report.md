# Badehaus X Phase 09 implementation report

December 2, 2026 · Demo mode and backend consistency

Phase 09 was started from the clean Phase 08 documentation checkpoint `d906161` on `hardening/phase-09-final`. Every Phase 09 register row was independently checked against the current source. Seven previously unverified demo findings were confirmed and fixed; F012 and F015 were reverified as already fixed. No production data was accessed or changed and no source was transmitted externally.

## Finding dispositions

| Finding | Disposition | Evidence |
| --- | --- | --- |
| F003 | Fixed | Browser-local private media completion now succeeds for the owning session. The media remains outside public profile references and is added to the private album only through the existing ownership and plan-limit validation. |
| F007 | Fixed | Demo bans persist on the account, remove active sessions, and block login, email verification and existing-session use until an administrator clears the ban. |
| F011 | Fixed | Rejected demo public postings and submissions are excluded from public reads while administrator moderation reads retain them. |
| F012 | Previously fixed and reverified | Demo call signaling continues to return the stable `CALL_UNAVAILABLE` error. |
| F013 | Fixed | The exported `ApiClient` contract is derived from the local adapter; the remote adapter is checked through `enforceApiClientContract`, and a regression compares both method sets. |
| F014 | Fixed | Registration writes the supplied display name, age and stats profile before returning. |
| F015 | Previously fixed and reverified | The 120-day cruise-message retention filter remains active on both durable writes and reads. |
| F018 | Fixed | Local early-access signup uses `validateEarlyAccessSignup` from `launchAccess.ts`; normalization and idempotent acknowledgment remain unchanged. |
| F022 | Fixed | Durable local state now carries a monotonic revision and raw-snapshot guard. A stale tab gets an explicit `LOCAL_STATE_CONFLICT`, refreshes from the newer snapshot and cannot silently overwrite it. |

The complete correction register is [PHASE_09_REVIEW_FINDINGS.csv](hardening/PHASE_09_REVIEW_FINDINGS.csv); the master dispositions remain in [FINDINGS_REGISTER.csv](hardening/FINDINGS_REGISTER.csv).

## Implementation details

- `LocalUser` now stores optional ban timestamp and reason fields. Admin ban/unban mutates the persisted account, ban removes all account sessions, and session creation and lookup enforce the persisted ban.
- `completeMediaUpload` treats `photo_private` as account-owned media rather than a public-profile attachment. The owner check, upload-complete check and private-album preference validation remain required.
- Public demo reads filter rejected moderation rows. Admin moderation endpoints continue to expose the full queue.
- The remote adapter is checked against the canonical local client return type through a small contract assertion, while the public `apiClient` overload exposes one client shape to consumers.
- Local registration creates the same validated profile shape used by later profile updates.
- Browser-local durable state writes include a revision and compare the raw persisted snapshot before replacing it. Conflicts refresh the cached state and return a retryable, non-sensitive error instead of dropping a newer writer's changes.

## Regression evidence

- `tests/phase09DemoApi.test.ts` uses isolated in-memory browser storage and synthetic accounts to verify private album completion, ban persistence and revocation, rejected-content filtering, registration profile persistence, shared validation, stale-writer conflict recovery and local/remote method parity.
- The stale-writer test mutates the durable snapshot as an independent writer, verifies the newer revision and message remain intact after the stale operation is rejected, then verifies a retry succeeds from the refreshed baseline.
- Existing `tests/fixtures/phase01Browser.tsx` coverage continues to verify durable cruise-message expiry and non-persistent presence state.

## Validation

- `npm test -- --coverage=false` — passed: 53 suites, 443 tests (run with local loopback permission for backend and WebSocket integration tests).
- `npm run test:coverage` — passed: 53 suites, 443 tests; 92.61% statements, 86.44% branches, 90.95% functions and 96.60% lines.
- `npm run typecheck` — passed.
- `npm run build` — passed (standard edition).
- `DUALMODE_EDITION=google-play DUALMODE_API_BASE_PATH=https://api.example.invalid DUALMODE_WS_URL=wss://api.example.invalid/ws DUALMODE_PUBLIC_APP_URL=https://example.invalid/ npm run build` — passed (Google Play edition with synthetic HTTPS endpoints).
- `npm audit --audit-level=low --offline` — passed with zero vulnerabilities. No dependency changes were required.
- `git diff --check` — passed.

## Gate assessment and remaining blockers

Phase 09 implementation is complete locally and is stopped at the independent review gate. Phase 10 has not started. The hosted LiveKit credential-revocation verification and approved, independently verified handling of legacy production coordinates, actor-linked venue history, browser state and backups remain release blockers. Mandatory privacy requirements remain non-waivable. B013 and B053 remain Phase 05 follow-up work. No production data, live payments, marketing sends or deployments were performed.
