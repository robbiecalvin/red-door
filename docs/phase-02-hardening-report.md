# Badehaus X Phase 02 implementation and verification

November 30, 2026 · Database and persistence integrity

Phase 02 started from Phase 01 closure checkpoint `fce6bc3` on branch `hardening/phase-02`. The [findings register](hardening/FINDINGS_REGISTER.csv) carries forward all 179 original IDs. Nine Phase 02 findings were confirmed and repaired. The same auth repair resolves B018. The [Phase 01 closure register](hardening/PHASE_01_REVIEW_FINDINGS.csv) records the 19 independent-review findings separately.

## Implementation and regression evidence

| Finding | Change and regression |
| --- | --- |
| B001 | PostgreSQL profile hydration accepts known legacy string details and ignores malformed fields. A PGlite fixture reads the affected row and lists both profiles. Existing profile writes still validate inputs. |
| B004, B018 | PostgreSQL auth saves only changed users and sessions and explicitly removes previously known rows. Row-version checks reject stale updates and deletions. An account deletion also removes sessions for that account. Independent repositories retain one another's unrelated inserts in PGlite, and one registration writes one user row. |
| B005 | A fixed diagnostic handles idle pool errors. The regression emits a synthetic error and checks that connection details stay out of the log. |
| B021 | Favorites toggles and erasure use the committed community state inside its existing transaction. An API smoke test forces a file save failure, confirms the favorite stays absent, retries the add, and verifies it after restart and backup restore. |
| B026 | Signup writes stage a private file beside the destination and atomically rename it. A failed rename preserves the prior membership record after restart and permits a retry. |
| B038 | New imports check completed and incomplete source IDs already assigned to other accounts. The loopback import test verifies rejection in preview and apply and confirms that no second account is created. |
| B044 | Venue writes stage a private replacement and restore the in-memory state if replacement fails. Fault injection proves the previous venue remains readable from the running service and after restart. |
| B057 | PostgreSQL chat sends, read receipts and retention writes use message IDs and cursor keys. A transaction-failure fixture proves rollback and retry, media-only hydration, monotonic cursors and preservation of unrelated messages. The file-backed chat format stays compatible with existing snapshots. |
| B058 | Spot erasure removes only the erased participant's messages and read cursor while other authors remain. Tests verify that the surviving message and cursor persist and that erasing the last participant clears the thread. |

## Review and release conditions

- Auth SQL writes are bounded by changed rows. The auth service still constructs its in-process snapshot, and the queue reconciles state on a write conflict. Continuous authorization cache coherence across backend replicas remains outside this phase.
- Chat deltas remain in memory until committed. A later flush retries a failed transaction. HTTP acknowledgment and recovery across a process crash remain Phase 05 work under B013 and B053.
- The signup and venue stores use atomic replacement on the local filesystem and assume a single backend writer per file. The fault-injection tests cover a failed rename, and exclude power loss, shared-filesystem coordination and hosted PostgreSQL behavior.
- Keep Live disabled on unverified hosted LiveKit configurations until used and unused credentials have been tested after room closure.
- Approval is required before production cleanup of legacy coordinates, actor-linked venue history, browser state or backups. All tests used synthetic data.

## Local verification

| Command | Result |
| --- | --- |
| `npm run typecheck` | Passed. No standalone lint script is configured. |
| `npm test -- --coverage=false tests/postgresVerification.test.ts tests/phase02FilePersistence.test.ts tests/chatService.test.ts` | 44 tests passed. |
| `npm run test:coverage` | 426 tests passed in 51 suites. All thresholds met. Overall coverage was 92.29% statements, 86.71% branches, 91.26% functions and 96.52% lines. |
| `npm run build` | Standalone build passed with the existing large-chunk warning. |
| `DUALMODE_EDITION=google-play DUALMODE_API_BASE_PATH=https://api.example.invalid DUALMODE_WS_URL=wss://api.example.invalid/ws npm run build` | Play build passed with the same warning. |
| `npm audit --audit-level=low --fetch-retries=0` | Zero vulnerabilities reported. |
| `git diff --check` | Passed. |

## Independent review corrections

The supplied independent review covered 17 files and reported two minor findings, one unverified persistence concern, and zero confirmed major or critical findings. The original implementation checkpoint is `327629e`. The [review findings register](hardening/PHASE_02_REVIEW_FINDINGS.csv) links all three dispositions to the master register.

| Finding | Disposition and evidence |
| --- | --- |
| CR-P02-001 | Confirmed and corrected. Two backend processes on PostgreSQL 17 reproduced the stale update returning 503 and poisoning an unrelated update, which also returned 503. The production queue now captures per-operation before and after records and checks preconditions against an authoritative snapshot taken in one PostgreSQL read transaction. It rejects conflicting and dependent changes, persists eligible independent changes, and republishes reconciled application state. The HTTP test uses a held database row lock to deterministically queue overlapping operations. It verifies exact outcomes, newer credentials, deleted accounts, revoked sessions and restart recovery. |
| CR-P02-002 | Confirmed and corrected. Both favorites handlers return HTTP 503 and `STORAGE_ERROR` with their existing display messages. The smoke test injects separate read and write failures. |
| CR-P02-003 | Confirmed and corrected. Failed signup staging cleanup emits a fixed diagnostic. A simultaneous rename and cleanup failure test verifies that the original rename error reaches the caller and the diagnostic contains no paths or signup data. |

The auth queue revalidates whole rows and rejects changes that depend on rejected operations. It retains transiently failed work for retry and uses per-operation persistence outcomes for callers that wait on a save. It does not continuously synchronize auth caches across writers. B013 and B053 remain open in Phase 05. Hosted LiveKit verification and approval for legacy production data handling remain release conditions.

Phase 02 remains at the independent review gate because the auth correction materially changes persistence behavior. No additional source was transmitted.

### Correction validation

| Check | Result |
| --- | --- |
| `PHASE02_FIXTURE_DATABASE=<disposable-loopback-url> node --import tsx tests/fixtures/phase02AuthConflict.ts` | Passed against PostgreSQL 17 with independent backends, concurrent HTTP operations and restart. The same fixture returned 503 instead of 200 for an unrelated account update before the correction. |
| `npm test -- --coverage=false tests/postgresVerification.test.ts tests/phase02FilePersistence.test.ts` | 5 tests passed, including the simultaneous signup failure and the existing PostgreSQL persistence regressions. |
| `npm run test:coverage` | 427 tests passed across 51 suites. The HTTP smoke suite covered both favorites handlers. All thresholds passed with 91.98% statements, 86.38% branches, 90.38% functions and 96.14% lines. |
| `npm run typecheck` | Passed. |
| `npm run build` and the Play build with inert API and WebSocket URLs | Both passed with the existing large-chunk warning. |
| `npm audit --audit-level=low --fetch-retries=0` | Zero vulnerabilities reported. |
| `git diff --check` | Passed. |

[Security release blockers](hardening/SECURITY_RELEASE_BLOCKERS.md) · [Review verification](hardening/REVIEW_VERIFICATION.md)
