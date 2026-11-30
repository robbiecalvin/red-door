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

## Second independent review corrections

The supplied review of `cb0655c` covered 14 files and reported four major findings, including one security-classified finding, and zero critical findings. The [review register](hardening/PHASE_02_REVIEW_FINDINGS.csv) links CR-P02-004 through CR-P02-007 to the master register.

| Finding | Disposition |
| --- | --- |
| CR-P02-004 | Confirmed. The reference checkpoint returned 503 for a stale privacy mutation and incorrectly returned 200 for a queued equal-value request when the database held a different value. Equal-value requests now retain their row dependencies and verify the PostgreSQL row version before acknowledging success. A row-version conflict on an assertion-only operation permits one authoritative reload and a read-only recheck. |
| CR-P02-005 | Confirmed. The duplicate verification-attempt cache could survive replacement of the account snapshot. Verification now uses the persisted attempt fields. Incorrect codes wait for the associated save before returning the verification result. A valid code consumes the verification state and creates the session in one auth operation. The process-local password-reset cooldown remains additive, and a persisted outstanding link supplies the cooldown after a reload. |
| CR-P02-006 | Confirmed. Both storage failure and pending reconciliation now block non-health request processing. Read-only requests can trigger a shared recovery attempt, and recovery succeeds only once the coordinator is healthy. A mutation that returned 503 is never automatically resubmitted. An authoritative reload distinguishes a pre-commit failure, which permits an explicit retry, from a committed reset, which leaves the token consumed and sessions revoked. |
| CR-P02-007 | Confirmed. Mandatory GPS-storage compliance gates B006 and B039. Migration authorization, compliance verification and discretionary residual-risk acceptance serve distinct purposes. |

### Coordinator invariant evidence

- PostgreSQL row versions reject stale writes. The held-lock HTTP test verifies that rejected operations and dependent operations cannot acknowledge a conflicting durable value. Equal-value requests acknowledge success when their predecessor persisted or the authoritative row already matches. Independently valid concurrent changes still persist.
- The PostgreSQL and in-process service tests exercise the persisted five-guess limit and 15-minute window, active lockout after a stale resend, and restart. The HTTP fixture also verifies that a legitimate expired window starts a new count.
- The reset integration tests cover repeated recovery failure, concurrent read-only recovery, unauthenticated health availability, explicit retry after a definite failure and a failed acknowledgment after a successful commit. The latter leaves the durable password in effect and the original reset token and sessions unusable. Prior tests continue to cover account deletion and newer credentials through restart.
- The coordinator conservatively compares complete touched rows. It does not synchronize authorization caches continuously across active backend replicas. The test evidence covers the recovery and acknowledgment lifecycle, including restart, against disposable PostgreSQL 17.

Phase 02 remains at the independent review gate. B013 and B053 remain Phase 05 follow-ups. Hosted LiveKit verification and verified production GPS compliance under authorized data handling remain release conditions.

### Second correction validation

| Check | Result |
| --- | --- |
| Production HTTP multi-writer fixture on disposable PostgreSQL 17 | Passed. The prior checkpoint independently reproduced the equal-value false success. The corrected fixture passed with held PostgreSQL row locks, explicit queue signals, injected before- and after-commit failures, and backend restart. |
| `npm test -- --coverage=false tests/authService.test.ts tests/postgresVerification.test.ts` | 49 tests passed across two suites. |
| `npm run test:coverage` | 428 tests passed across 51 suites. All thresholds passed. Coverage reached 92.30% statements, 86.41% branches, 90.86% functions and 96.54% lines. |
| `npm run typecheck` | Passed. |
| Standalone and Google Play builds | Passed with the existing chunk-size warning. Play used inert API and WebSocket URLs. |
| `npm audit --audit-level=low --fetch-retries=0` | Zero vulnerabilities reported. |
| Git diff and register checks | No whitespace errors. The master register retains 179 entries, and the Phase 02 register records all seven review findings. |

The integration fixture now binds directly to OS-assigned loopback ports after a test run encountered a port collision. The complete fixture passed after that correction. The test mail and PostgreSQL services used synthetic data.

## Third independent review correction

The supplied review of `5325582` covered 12 files and reported one major finding, zero critical findings and zero security-classified findings. The [review register](hardening/PHASE_02_REVIEW_FINDINGS.csv) records CR-P02-008.

The disposable PostgreSQL 17 fixture reproduced the stuck deletion job through the Play HTTP flow. The final auth transaction committed, the caller received a simulated acknowledgment error, and the job remained pending. Once reconciliation loaded the absent account, the next erasure generated no user or session delta. The coordinator rejected it under its general empty-operation rule. A separate pre-commit test also showed that a background retry needs to recover auth storage because it runs outside the HTTP gate.

An auth erasure now carries the specific deleted user ID into the coordinator. Before success, PostgreSQL checks that both the account and its sessions are absent in the transaction that applies any remaining changes. An existing user or session fails the assertion. Regular account and session writes retain row-version checks, and generic empty operations still reject. The background job reconciles unhealthy auth state before retrying. The deletion job still writes `completedAt` only after the full cleanup callback succeeds.

### Regression and invariant evidence

- The Play fixture covers normal deletion, an unauthorized admin lookup, an invalid confirmation, a post-commit acknowledgment failure, and a pre-commit failure. It checks durable `completedAt`, absent users and sessions, the retry count, no repeat cleanup after completion, and completed state after restart.
- A repository assertion against an existing account rejects. The prior multi-process fixture also rechecks stale and dependent writes, equal-value assertions, unrelated queued work, verification lockout, password-reset recovery, revocations, and restart.
- Adjacent auth update and reset paths retain their existing assertion and retry semantics. The only production caller of auth erasure is the confirmed account-deletion job.
- B013 and B053 remain Phase 05 follow-ups. Hosted LiveKit verification and verified production GPS compliance under authorized data handling remain release conditions. Phase 02 remains at the independent review gate.

### Third correction validation

| Check | Result |
| --- | --- |
| Production HTTP fixture against disposable PostgreSQL 17 | Passed, including the Play deletion workflow and all earlier coordinator invariants. The same Play regression failed at the completion assertion on `5325582`. |
| `npm run typecheck` and targeted auth and PostgreSQL Jest suites | Passed. |
| `npm run test:coverage` | 428 tests passed in 51 suites. All thresholds passed. Overall coverage was 92.30% statements, 86.41% branches, 90.86% functions and 96.54% lines. |
| Standalone and Google Play builds | Passed with the existing chunk-size warning. Play used inert endpoints. |
| `npm audit --audit-level=low --fetch-retries=0` | Zero vulnerabilities reported. |
| Git whitespace and register checks | Passed. The master register retains 179 entries, and the Phase 02 review register now contains eight entries. |

## Phase 02 closure

The fourth independent review of `ad21314` covered 10 files and returned one trivial test finding with zero critical, major, minor or security-classified findings. CR-P02-009 adds a synthetic orphan session for an absent account. PostgreSQL rejected the erasure assertion while it existed and accepted it after removal. In an isolated source copy, removing the session predicate failed the new rejection assertion. Existing production code required no correction.

The disposable PostgreSQL test, 428 tests in 51 suites, coverage thresholds, typechecking, both edition builds and Git whitespace checks passed. Phase 02 is closed. The hosted LiveKit and mandatory production privacy gates remain open. B013 and B053 remain Phase 05 follow-ups.
