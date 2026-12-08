# Usage report workflows

Usage reports show consumption over a period. They are not balances: use
`get_user_balance` or `list_user_service_balances` for the current month's
access decision. Quantities are Copilot credits (`unit: copilotCredit`), never
currency, prices or invoice amounts. The API is Preview/beta.

## Choosing a tool

| Question | Tool | Selector |
|---|---|---|
| Who consumed most on a day | `list_usage_records` with `dimension: user` | one completed UTC day |
| Consumption of one user, group or service on a day | `get_usage_record` | one completed UTC day |
| Which groups or services consumed | `list_usage_records` with `group` or `service` | one completed UTC day |
| Consumption by funding class | `list_funding_usage_records` | one UTC month |
| Raw usage of one user | `get_user_usage_detail` | window of at most 24 hours |
| Per-service raw usage of one user | `list_user_usage_services` | same window |
| Sessions of one user | `list_user_usage_sessions` | same window |

The three per-user detail tools return personal activity data (session IDs and
first/last activity times). They are present only while the operator keeps usage
detail reads enabled. Use them only for an explicitly stated purpose.

## Time selectors

Selectors are required query values and are not adjusted by the service.

- Daily records: `startDate` as `YYYY-MM-DD` (UTC, inclusive) and `endDate` as the
  next day. Exactly one completed UTC day; the current day, future days and
  multi-day ranges are rejected. The tool's error names the latest completed day.
- Funding: `month` as `YYYY-MM`. Date ranges are rejected.
- Detail: `startDateTime` and `endDateTime` as UTC ISO 8601. Start must be before
  end, end not in the future, at most 24 hours, and the window must not cross a
  UTC calendar-month boundary. An end of 00:00Z on the first of the next month is
  valid; split a longer period at that boundary.
- Translate natural language ("gestern", "letzte Woche", "November") into these
  selectors using the actual current UTC date. State the exact UTC period used.
- For several days, call one day at a time and sequentially. Stop on a throttling
  error, report Retry-After and clearly mark the covered days. Do not run parallel
  requests and do not claim a multi-day total from an incomplete series.

## Queries and paging

- Daily lists accept `top` 1-100 (default 10; out of range is rejected, not capped),
  `count`, `select`, `orderby` on `consumedQuantity` only (`asc` or `desc`) and an
  `id` filter by the dimension's key. No `$skip` or `$search`.
- Sessions accept `top` up to 100 (default 20). Funding records and per-service
  detail are complete results and not paged.
- Follow a returned `nextLink` unchanged and only for the same request. A
  continuation is not a point-in-time snapshot; rows can repeat or be missed.
- `top` is an upper bound, not a guaranteed page size.

## Interpreting results

- Report `dataStatus` or `latestSourceDateTime` as freshness. They do not prove that
  a period is complete or closed.
- 404 `usageDataUnavailable` means no usage is represented. It is neither proof of
  zero consumption nor of a nonexistent user. An out-of-scope user also returns 404.
- 503 `sourceUnavailable` is an error, not zero consumption.
- Daily records and raw detail are not interchangeable: consumption and
  `sessionCount` can differ. Detail sessions may not sum to the parent total, and
  per-service rows are rounded independently.
- Group records show attributed consumption only. They are not a budget,
  allocation or chargeback statement.
- `serviceId` values are case-sensitive category keys. Use returned values and do
  not assume a fixed list.
- Apply the whole-credit display rule from [read workflows](read-workflows.md#whole-credit-display).
  Keep raw precision unchanged and never show an unavailable quantity as zero.

## Permissions

User and group records and all per-user detail need delegated
`CopilotCostManagement-UserData.Read.All`. Service and funding records need
`CopilotCostManagement-Reports.Read.All`. Consent does not replace the signed-in
user's applicable role. Report a 403 as an access problem, not an empty result.
