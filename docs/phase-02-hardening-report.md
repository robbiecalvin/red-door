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

- Auth SQL writes are bounded by changed rows. The auth service still constructs its in-process snapshot, and a worker whose row versions have become stale needs a reload or restart before retrying a conflicting write. This phase does not establish coherent authorization caches across simultaneously active backend replicas.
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

The local diff was checked for added credential markers. CodeRabbit authenticated, and its organization usage endpoint denied access to billing summary data. Automatic approval review rejected submission of the private Phase 02 diff to CodeRabbit because the specific external transfer requires explicit authorization. The independent review remains pending. The implementation checkpoint is `327629e`.
