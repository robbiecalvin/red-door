# Badehaus X Phase 05 implementation report

December 1, 2026 · Messaging and unread architecture

Phase 05 began on `hardening/phase-05` from checkpoint `cfe246d`. Initial confirmed repairs preserve stable HTTP error contracts for private inbox and group messaging routes.

| Finding | Disposition |
| --- | --- |
| B052 | Fixed. Private inbox rejections now include a stable `code` alongside the safe message. |
| B059 | Fixed. Group messaging preserves `MemberError.code` in HTTP responses and uses a stable fallback for unexpected failures. |

The Phase 05 implementation is locally covered, but B013 and B053 remain recorded as Phase 05 follow-up work for release assurance. Their coordinator behavior is covered by existing tests; the follow-up status is retained until the independent review and release records agree on the final scope.

## Validation

- `npm run typecheck` pending after the current messaging changes.
- `npm test -- --runInBand --coverage=false tests/apiSmoke.test.ts tests/chatService.test.ts tests/postgresVerification.test.ts tests/privateInboxRoutes.test.ts tests/customerAutoReplies.test.ts` passed with loopback access.
- `npm run typecheck` passed.
- PostgreSQL private inbox state now uses the dedicated `private_inbox_state` table; file mode retains its existing fallback.

Production release blockers remain unchanged: hosted LiveKit credential revocation verification and approved, independently verified legacy privacy migration and backup handling.
