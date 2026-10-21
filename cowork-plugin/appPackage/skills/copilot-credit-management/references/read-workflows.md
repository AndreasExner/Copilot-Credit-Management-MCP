# Read workflows

## Whole-credit display

Apply this rule to displayed credit balances, consumption and credit limits
from all supported reads. Commercially round only actually returned credit
quantities to the nearest integer, with halves away from zero. Examples:
12.49 -> 12; 12.50 -> 13; 0.49 -> 0; 0.50 -> 1; -12.50 -> -13.
Normalize negative rounded zero to 0. Show no decimal places or trailing
.0/,0. Preserve the original API quantities and units; do not round percentages
or non-credit units under this rule, guess a conversion or infer a missing unit.

Missing/null/error quantities remain unavailable, never zero. Explicit raw
zero remains zero. State that credits are rounded for display and a displayed
0 can result from rounding a nonzero quantity. Do not claim zero consumption
or remaining balance merely because its rounded display is 0.
Never derive remainingQuantity from purchased minus consumed values.
If a permitted total is explicitly requested, use compatible unrounded values
and round only the final display, not intermediate inputs.

## Balance

Call `get_tenant_credit_balance` without arguments. The result has the server's
structured response wrapper, including `data` for the Graph response. Inspect
the actual data rather than assuming a fabricated fixed row layout.

List the returned balance records and clearly identify their returned billing
method, period or other discriminators where present. Show remaining credits
only from `remainingQuantity` when that field exists. Preserve explicit zero;
represent omitted or null quantities as unavailable, not zero. Do not calculate
an alternative remaining amount or combine incompatible units or periods.

## Spending policies

Call `list_spending_policies` without `nextLink` initially. Inspect the policy
collection and `@odata.nextLink` in the actual returned Graph data. Use
`nextLink` only with that exact service-returned value.

For a full inventory, read subsequent pages sequentially. Do not change,
decode/re-encode, shorten, manufacture or add `$top` to continuation URLs.
If a page fails, retain the verified earlier rows and explicitly mark the
inventory incomplete. An empty successfully returned collection is different
from an unavailable or failed response.

Summarize each policy using fields that actually exist, such as its returned
identifier, display name, status, period, limits or assignments. A field's
absence does not prove an unlimited budget, an unassigned policy or zero usage.
Assigned groups are available through the separate read below, not inferred
from omitted policy fields. Writes are optional and separately protected; see
[write workflows](write-workflows.md) before any requested mutation.

## User service balances

Call `list_user_service_balances` without arguments for the signed-in user's
own data. The server uses the validated caller's Entra object GUID, not a preset
administrator. For another authorized user, pass `userId` as their Entra object
GUID. Do not pass an email address, name, guessed identifier or tenant ID.

Read the actual `data` payload and its collection. Keep service identifiers,
returned quantities, units and periods distinct. Do not invent response fields
or equate consumption with remaining balance. Display quantities only when
actually supplied by the service, preserving zero versus absence.

For a Cowork-only view, select actual returned `serviceId: cowork` records for
display after each page. Do not add an undocumented server-side query. If none
are returned, state that no matching record was returned, not zero usage.

Follow any `@odata.nextLink` in the returned `data` unchanged using `nextLink` with the same
`userId` (or keep it omitted for the caller). Never switch users between pages.
Mark partial results incomplete if paging fails.

The public API requires the delegated `CopilotCostManagement-UserData.Read.All`
scope. The previously approved two tenant/policy read scopes do not imply this
additional consent. Consent errors, roles and endpoint availability must remain
explicit errors. UserData alone does not authorize the roster reads below.

## Public API contracts and diagnostics

Use the discovered input schema for each tool rather than forwarding arbitrary
Graph URLs or JSON. Initial query options and a continuation URL are separate
requests: follow the full returned nextLink unchanged, including any `$top`.
Never add options, change the selected resource or construct a skip token.

Policy lists support select, top, count, ordering on displayName/createdDateTime
and restricted eq/ne filters on displayName, createdDateTime and qualified
policy status, combined with and/or. They do not support expand, skip or search.
User service lists have a different filter contract: case-sensitive serviceId
eq/in and isConsumptionAllowed eq, combined with and only; ordering is serviceId.
Use only options exposed by the discovered schema. Selecting fields may omit
data necessary for a conclusion; do not treat omitted limits as unlimited.
Group/recipient lists offer an optional reference-only representation, not
arbitrary OData filtering.

For a particular policy, read its details and preserve the returned parent-policy
ETag exactly (the wrapper's `etag`). Service settings may additionally include
parentEtag/parentStatus.
Service identifiers are case-sensitive categories, not Entra GUIDs; use actual
returned/supplied values, not an invented exhaustive service list.

Read a user balance by supplied/discovered user GUID, or the caller where the
tool permits omission. There is no tenant-wide list of userBalances. A parent
balance can expand serviceBalances where supported. Preserve access decisions,
accessDecisionReason, selected spendingPolicyId, freshness information and
unevaluatedServices. Partial evaluation is not a complete result; all sources
unavailable can produce 503 rather than a zero balance.

For policy limits distinguish limited quantities (including explicit zero) from
the concrete unlimited quantity type; preserve unit copilotCredit. Periods are
UTC calendar months resetting at 00:00 UTC on the first day. Billing method flags
can be combined. Do not infer a currency value, invoice or credit purchase.

Retain source request ID, observation time, error code and useful innerError
diagnostics without exposing credentials. Surface 400/403/404/409/412/429/503
explicitly; missing access is not an empty successful collection. On 412 do not
silently refresh/replay a mutation or use wildcard If-Match. Observe Retry-After
and existing sequential request budgets.

## Basic user profiles

Call `get_user_basic_profile` with a supplied or discovered Entra user GUID as
required `userId`. It reads basic profile fields using delegated
`User.ReadBasic.All`; the group-membership permission alone may return only
member GUIDs and null properties. Selecting fields does not grant access.

The result's `data` contains only the returned id, displayName and
userPrincipalName. `nameResolutionStatus` is complete when both name fields are
nonblank, partial when only one is available, and unavailable when neither is.
Missing, null and empty fields remain distinct in the returned data. Show the
GUID and an explicit unavailable status rather than guessing a name or email.
The UPN is a sign-in name and need not be the user's email address.

Profiles are not paged. A mismatched response ID, invalid response, inaccessible
profile, deleted user or missing consent is an error. This read does not
substitute the caller for the target user or broaden group/balance permissions.
Use the returned observation time; it is not an atomic roster snapshot.

## Policy user table

For "Erstelle eine Tabelle aller User in Cowork Large, inkl. aktuellem Stand"
or "Erstelle eine Tabelle mit den aktuellen Copilot Credits der Policy Small":

### Preferred aggregate workflow (backend 0.5.0 or later)

Resolve the actual policy by paging `list_spending_policies`; clarify ambiguous
names. Call `list_policy_user_balances` with its exact `policyId`. Transitive
membership is the default; use false only for requested direct membership.
This tool does the roster/profile/balance loop on the server, without scripts
or parallel per-user tool calls. Profile lookup runs once per distinct user
whose names are missing, and balance reads continue after a profile failure.

Follow every returned opaque `continuationToken` sequentially with the same
policy and either omitted or unchanged membership mode. This is not a Graph
`nextLink`. A response can contain zero rows while groups/members are being
discovered; it is not an empty policy when a token remains. Keep collected
rows and deduplicate replayed responses by user GUID.

Each response is bounded to at most eight upstream dispatch attempts, five
completed user rows and a 15-second overall budget. `serviceBalancePages` holds
original per-user Graph response wrappers, including `data.value`, returned
metadata/request IDs and observation times. Preserve units/periods and missing
versus zero; show only actually returned `serviceId: cowork` records when asked
for Cowork. `no_records` or an absent Cowork record does not mean zero credits.

Retain sourceGroupIds, nameSources and any nameConflicts. Report each row's
nameResolutionStatus, profileLookupStatus/profileError and balanceStatus/
balanceError separately. `status: complete` means processing finished; it does
not guarantee a name was available or prove policy enforcement. `partial`,
rosterComplete false, failed-read counts or group errors mean the corresponding
inventory/read is incomplete. Do not omit failed users or turn errors into zero.

Apply the bounded continuation rule below to `status: paused` and lost replies.
The server performs no internal retry loop. Tokens are caller/policy/mode-bound and expire after
15 minutes; restart or another replica makes them unavailable. Never substitute
another caller or guess tokens. A replay of the last response does not re-read
Graph and must not duplicate table rows.

Limits are explicit: 20 workflows, 100 groups, 1,000 users, 1,000 collection
pages, 2 MiB buffered state, 128 KiB per row and 256 KiB per MCP tool payload
(text and structured content combined). On a limit
error, explain the incomplete aggregate and use the individual paged MCP tools
where appropriate. Do not bypass the connector. No app-only Graph or write
permission is needed or requested. The same read permissions apply, including
User.ReadBasic.All for missing names. A new plugin alone cannot deploy the tool.

### Bounded continuation

Backend 0.5.1 advertises server-side continuation backoff in the discovered
aggregate tool description. Only that capability permits automatic short-wait
continuation: for a valid returned token and a wait of at most 10 seconds,
continue sequentially in the same task with the newest returned token and
unchanged policy/mode. The backend enforces the remaining wait before Graph
dispatch inside its existing 15-second budget. It does not retry a failed
Graph operation internally. The one-second base request spacing is unchanged.
For older/unknown backends, stop and request deliberate continuation after
waiting; never assume a Cowork sleep tool, run scripts or bypass the connector.

Keep all collected rows. Report interim verified progress such as 35/53 and
continue to the final consolidated table. If a reply is lost after a token was
sent, repeat the exact last request with that same previously sent token to
recover the replayable reply, not a guessed newer token. Deduplicate replayed
rows case-insensitively by GUID. Loss of the initial tokenless response cannot
be recovered by guessing a token or silently creating replacement workflows.

Stop on the third consecutive pause/interruption without observable progress.
Reset the counter only when new unique rows, processed/discovered counters or
the phase advance; changing tokens or timestamps alone is not progress.
Do not immediately repeat a still-busy advancement. Long waits above 10 seconds,
expired/invalid tokens, unavailable continuation, or permanent/authentication
errors require an explicit progress/error report, not an automatic fresh run.
Never shorten Retry-After to the ten-second automatic-wait boundary.
Do not automatically sign out, grant consent or start parallel replacement runs.

### Consolidated primary table

Produce one primary table row per distinct user GUID across every response,
including unavailable names, absent Cowork records and failed balance reads.
Apply the whole-credit display rule. Explain additional returned records or
incompatible periods/units separately instead of duplicating the primary user
row or fabricating a combined balance.

Before declaring completion, compare the distinct collected GUID count with
terminal usersProcessed and usersDiscovered, verify no continuation remains,
and inspect status, rosterComplete and failed-read/group errors. Terminal
partial processing is not proof of complete balances or a complete roster.
The reported Policy Small fixture has 53 people: a pause at 35/53 must retain
those first 35 and subsequently include all 53 distinct users, not only the
last 18. Never hard-code 53, trim additional real users or invent missing users
when live discovery differs. An interrupted 35-row report is explicitly
incomplete, not a complete 53-person table.

### Individual-tool fallback

Use this only when the aggregate tool is not discovered or cannot represent
the requested scope within its explicit limits. Explain a missing backend
capability; installing a newer plugin alone does not add server-side tools.

1. Page `list_spending_policies` completely to resolve the actual requested
   policy by its returned name and ID. If multiple policies match, clarify the
   target; never guess an ID or treat the name as an identifier. Keep limits
   separate from actual user balances.
2. Call `list_policy_assigned_groups` with that exact `policyId`. Follow every
   returned `@odata.nextLink` unchanged for the same policy. The type-cast route
   applies to selected-groups policies, not all policy types. A failure or
   unsupported policy type is not evidence of no assignments.
3. For each distinct assigned group GUID, page `list_group_users` sequentially.
   Use `transitive: true` by default for all nested user members, or false when
   the user explicitly asks for direct members. Keep mode and group fixed
   while following each next link. This is a directory-membership roster:
   nested membership does not establish effective policy targeting, precedence
   among multiple policies or enforcement. Membership uses an eventual index
   and may lag recent changes.
4. Deduplicate users by returned GUID case-insensitively across pages and groups
   while retaining all their source group IDs/names. If displayName or
   userPrincipalName is missing, null or blank, call `get_user_basic_profile`
   once per distinct user after deduplication, sequentially. Skip profile lookup
   when both fields are already available. Fill only missing fields, preserve
   existing fields and source provenance, and disclose any conflicting values.
   If the tool, consent or profile is unavailable, retain the GUID and explicit
   name-resolution status. Do not request a wider directory permission.
   Continue balance reads even if profile resolution fails.
5. For each distinct user, call `list_user_service_balances` sequentially using
   that GUID as `userId`; follow all its pages. Display only actually returned
   `serviceId: cowork` records. Preserve units/periods and explicit zero; use
   explain incompatible periods/units or multiple Cowork records separately
   while retaining one primary row per user.
   A failed read or absent Cowork record remains unavailable, not zero.
6. Produce a table using fields actually returned: user name/UPN if available,
   user GUID, source groups, service/period/unit, consumed quantity, remaining
   quantity, separate profile/balance statuses and observation times. Omit or mark unavailable fields
   rather than fabricating values. Do not calculate remaining credits from
   purchased minus consumed quantities.
7. State the policy ID, membership mode, number of distinct groups/users read
   and completeness of assignments, membership and balances separately.
   Keep users with balance errors in the table, with safe error codes when
   available. List failed groups separately because their missing users cannot
   be enumerated. Report all pending continuation pages. Detect repeated next
   links and stop with an explicit incomplete result rather than looping.
   For throttling/timeouts in this individual-tool fallback, honor Retry-After
   and request deliberate continuation; these tools do not expose the aggregate
   workflow's server-side pause gate or replay guarantee.

This table shows the current returned per-user service data for the directory
roster, not a policy-specific financial statement, effective policy assignment
proof or an atomic snapshot. Server timestamps are observation times; do not
invent a shared service timestamp. An empty successful assigned-group page
after complete paging means no groups were returned, not zero tenant usage.
If the necessary tools are not discovered, explain the missing capability and
updated-plugin requirement; never bypass the connector.

Additional roster prerequisites are delegated
`CopilotCostManagement-Assignment.Read.All` and `GroupMember.ReadBasic.All`
on the MCP app, in addition to UserData for balances. Signed-in-user directory
roles, tenant eligibility and endpoint availability remain separate. Hidden
membership may require separate authorization; disclose incompleteness and
do not request `Member.Read.Hidden` or a broader permission automatically.
Basic-profile resolution additionally needs `User.ReadBasic.All`; administrator
review may be required by tenant consent policies. Profile failure affects name
completeness, not the known user roster or previously verified balance values.
Do not silently repeat the same profile lookup for each source group or cache
profiles across signed-in callers. If the profile tool is not discovered, the
backend must be updated; a new ZIP alone cannot expose that server capability.

## Suggested user requests

- "Zeige mein Copilot-Credit-Guthaben."
- "Liste alle Copilot-Ausgabenrichtlinien."
- "Erstelle eine Uebersicht aus Guthaben und Ausgabenrichtlinien."
- "Zeige meine Copilot-Serviceguthaben und meinen Cowork-Verbrauch."
- "Erstelle eine Tabelle aller User in Cowork Large, inkl. aktuellem Stand."
- "Erstelle eine Tabelle mit den aktuellen Copilot Credits der Policy Small."

These are read requests. A report should state the current caller/tenant
context only when safely supplied by the runtime, not from a preset account.
Do not expose or ask for access tokens to establish that context.
