# Credit request workflows

A credit request asks for additional or first-time access to credits. It comes
from a user outside this connector; this connector cannot create or delete one.
The API is Preview/beta. Approving or rejecting records a decision on the
request; approval alone does not assign credits or change a spending limit.

## Reading requests

- `list_credit_requests` returns newest first and excludes audit-only requests.
  Filters: `state` (only `pending`, unqualified) and `serviceId`, at most one of each.
  `top` is 1-200 (default 50); follow a returned `nextLink` unchanged.
  `select` allows only `id`, `state`, `requestType`, `requestedBy`, `decisionBy`,
  `createdDateTime`, `lastModifiedDateTime`, `expirationDateTime` and `serviceId`.
  Other options such as ordering, expand or skip are not supported.
- `get_credit_request` reads one request and returns its strong ETag. A request
  that does not exist returns 404 `itemNotFound`.
- Requests carry no amount or unit. Do not state or invent a requested quantity.
- States: `pending`, `approved`, `rejected`, `cancelled` (historical, cannot be set).
  Types: `firstTimeAccess`, `additionalCredits`, `unknown`. `serviceId` is an open key.
- A 503 `serviceNotAvailable` is an error, not an empty list.

## Deciding

Decisions go through the confirmed change pipeline in
[write workflows](write-workflows.md): prepare, show the preview, obtain explicit
confirmation of exactly these requests, execute, read back.

1. Read each request first and use its current strong ETag. Never use a weak
   (`W/`) ETag or `*`, an ETag from an older read or an invented value.
2. `update_credit_request` accepts `state` of `approved` or `rejected`. A pending
   request can move to either. Setting the same state again changes nothing but
   still checks the ETag. A decision resets the request's expiry.
3. `batch_record_credit_request_decisions` takes 1-100 items with unique
   `requestId`, each with its own `etag` and `state`. It is **not atomic**: the
   response lists a status per item (`succeeded`, `notFound`, `preconditionFailed`,
   `invalidStateTransition`, `failed`) with `succeededCount` and `failedCount`.
   Report every item. After a partial result, re-read the affected requests to get
   current ETags and prepare a new confirmation for the remainder only; resending
   the original batch fails for items that already succeeded.
4. A stale ETag (412) or a conflicting concurrent change (409 `invalidTransition`)
   requires a fresh read and fresh confirmation. A missing If-Match (428) or a
   malformed, weak or wildcard ETag (400) is a request error. Never retry
   automatically.
5. Do not decide on the user's behalf from a policy, a pattern or earlier
   approvals. Present requester, service, type and age so the user can decide.

## Permissions and roles

Reading needs delegated `CopilotCostManagement-CreditReq.Read.All`; decisions need
`CopilotCostManagement-CreditReq.ReadWrite.All`. Learn lists Billing Administrator,
Global Administrator, AI Administrator, Global Reader or AI Reader for reading, and
Global Administrator, Billing Administrator or AI Administrator for deciding.
Application permissions are not supported for credit requests. Requests and
decisions identify individual people; use them only for the user's stated purpose.
