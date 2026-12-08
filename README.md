# Copilot Credit Management remote MCP

> [!CAUTION]
> **EXPERIMENTAL REPOSITORY - NOT FOR PRODUCTION USE.**
> This server, plugin and Skill are proof-of-concept components for controlled
> internal evaluation, not a Microsoft-supported product or a production-ready
> service. Passing tests or successful API calls do not establish production
> readiness. Independently verify results before financial or administrative use.

> [!WARNING]
> **PREVIEW API / MICROSOFT GRAPH BETA.**
> The underlying Copilot cost management API is prerelease and uses `/beta`.
> Endpoints, permissions, schemas and availability may change or be withdrawn.
> These APIs are not supported for production applications. See
> [Microsoft Graph's beta support policy](https://learn.microsoft.com/en-us/graph/versioning-and-support).

> [!WARNING]
> **FEATURE-DEMO DEFAULTS - EVERYTHING IS ENABLED.**
> Version 0.7.0 registers every function by default, including changes to
> spending policies, service settings, alerts, group/recipient references and
> credit request decisions (`ENABLE_COST_MANAGEMENT_WRITES=true`) as well as
> per-user usage detail and session reads (`ENABLE_USAGE_DETAIL_READS=true`).
> These expose and can alter business-relevant and personal data. Each change
> still needs delegated Graph consent, the signed-in user's role and explicit
> confirmation, but for anything beyond a demonstration set both flags to
> `false` (Bicep parameters `enableCostManagementWrites` and
> `enableUsageDetailReads`) and review privacy and works council requirements.

Azure-hosted, single-tenant Streamable HTTP MCP server for the delegated
Microsoft Graph Copilot cost management API. No runtime user account is fixed
in the server or deployment package.

## Current delivery stage

This repository is a tenant-neutral source template, not a shared hosted
service. Configure your own authorized single-tenant deployment. Actual tenant,
subscription, application and resource identifiers belong only in ignored local
state; the source manifest contains explicit configuration markers.

Version 0.7.0 covers all 36
operations of the public API and adds per-client rate limiting. The existing
evaluation backend was updated to 0.7.0 on 2026-12-08 (healthy revision, 36
tools registered, exact controls otherwise unchanged, rate limit verified live
from a fixed egress address: 429 from request 121 at the default of 120 per
minute). This is a deployment verification only: signed-in Cowork/Graph
acceptance of the new operations, administrator consent for the Reports and
credit request scopes, and a CodeQL re-scan after the push are still pending.
Release publication is separate. The 0.6.0
text below is historical evidence for the 22-operation level and its acceptance,
not acceptance of the new operations.

Version 0.6.0 extended the public API coverage while retaining the original
seven tools listed below. The existing evaluation backend was updated on
2026-10-21; optional writes were subsequently enabled with explicit user approval.
Public release publication is separate.
The 0.5.1 rollout and user acceptance below are historical evidence, not live
acceptance of the new operations.

**0.6.0 rollout (2026-10-21):** existing-app deployment succeeded; the new
healthy revision receives 100% traffic. Live health/notices/OAuth metadata and
anonymous/invalid-token MCP 401 were verified. Full configuration, template,
identity, tags and location match the predeployment snapshot except for image.
In-container SDK discovery confirms version 0.6.0, 14 read-only tools and writes
disabled, with zero Graph calls. The configured plugin ZIP passes schema/archive
checks with stable app/OAuth IDs. On 2026-10-21 the user reported that the plugin
test worked. This records successful user-reported acceptance of the deployed
read-only plugin, not independent inspection of its output or proof that every
new endpoint was tested. Writes were disabled during that test; no consent grants
or test mutations were performed by the assistant.

**Subsequent write enablement (2026-10-21):** the user explicitly approved all
eleven optional mutations. The existing app now opts in with
enableCostManagementWrites=true; infrastructure defaults remain false.
The healthy revision receives 100% traffic and SDK discovery confirms
26 tools: 14 reads, preparation and eleven mutations, with zero Graph calls.
Exact live comparison confirms only the runtime flag changed; image, identity,
ingress, resource limits, scaling and other settings are unchanged.
113 targeted API contract/HTTP tests, both IaC entrypoint builds, offline setup,
scoped Azure validation and health/auth checks pass.
Both delegated write consent scopes have a prepared admin-review URL; no
consent was granted by the assistant. After write enablement and consent
instructions, the user reported a successful test on 2026-10-21. This records
user-reported write-workflow acceptance, not independent inspection of grants,
mutation results or proof that all eleven operations were exercised.
Consent, applicable runtime roles and per-change confirmation remain required.

The original seven reads remain compatible:

- `get_tenant_credit_balance`
- `list_spending_policies`, including validated, unchanged continuation URLs
- `list_user_service_balances`, with an optional target Entra user GUID;
  omitted means the validated signed-in caller's own service balances.
  Requires delegated `CopilotCostManagement-UserData.Read.All` consent.
- `list_policy_assigned_groups`, using the returned opaque policy ID and the
  selected-groups policy route. Requires delegated
  `CopilotCostManagement-Assignment.Read.All`.
- `list_group_users`, with a returned group GUID and explicit direct/transitive
  mode (nested users included by default). Requires delegated
  `GroupMember.ReadBasic.All`; uses eventual consistency and user-only results.
- `get_user_basic_profile`, for targeted basic names/UPNs with `User.ReadBasic.All`.
- `list_policy_user_balances`, for bounded server-side roster/profile/balance
  aggregation with caller-bound continuation rather than per-user tool fan-out.

**Historical 0.5.0 rollout (2026-10-12):** the existing evaluation backend was updated
from 0.3.0 to 0.5.0. Live revision health, unchanged deployment controls and
seven registered tools were verified. Registration was checked in-container
through the SDK without Graph access; this is not signed-in Cowork/Graph
acceptance. Installing a plugin alone never updates its server.

**User acceptance (2026-10-12):** the user reported successful testing of
version 0.5.0 and explicitly approved it. This is user-reported release
acceptance, not independent verification of individual Graph grants or a
production certification. The experimental and Preview API warnings remain.

**0.5.1 rollout (2026-10-12):** the matching backend is deployed; both neutral
and privately configured packages pass schema/archive validation. Health,
OAuth metadata, 401 rejection, exact unchanged resource controls and seven
SDK registrations with advertised backoff were verified. Registration made
zero Graph calls. All 183 backend tests, 26 package tests, typecheck, build
and offline setup tests pass, including six timeout/429/503 recovery cases
from 35 to 53 distinct users. The user reported positive Cowork acceptance of
0.5.1 on 2026-10-13. This closes the user-acceptance gate; the actual table,
individual Graph grants and UI output were not independently inspected.
Static Skill checks alone are not proof of whole-credit UI output.
No new tools, permissions or resources were introduced.

### Basic profiles: missing user names

`get_user_basic_profile` was introduced in local source 0.4.0 and is included
in the 0.5.0 backend rollout together with aggregation.
Public ZIPs are deliberately unconfigured templates, not import-ready plugins.
Configure and validate a local ZIP before importing it, and deploy a matching
backend through a separately authorized Azure workflow.

The membership read selects names but only requests membership permission.
Graph can therefore return member GUIDs with null profile properties. The new
tool uses a required user GUID and delegated `User.ReadBasic.All` to read only
`id`, `displayName` and `userPrincipalName` from Graph v1.0. It checks the
returned ID, preserves missing/null/empty fields and reports name resolution
as complete, partial or unavailable. It does not expand the existing group
or balance scopes or resolve an email address into an object ID.

The Skill deduplicates users before resolving missing names/UPNs once per user.
It retains already returned fields and source provenance, discloses conflicting
values and continues balance reads after a profile error. GUIDs and separate
profile/balance statuses remain in the table. A UPN is not necessarily email.
Local tests cover GUID-only membership followed by a matching named profile,
caller isolation, unavailable profiles and subsequent balance reads; these
are not proof of real Cowork name resolution.

After an authorized matching-backend deployment, prepare consent review with:

```powershell
pwsh -NoProfile -File .\scripts\New-GraphConsentUrl.ps1 `
  -McpPublicUrl $mcpPublicUrl `
  -IncludePolicyRoster -IncludeUserProfiles
```

This requests the current five read scopes plus `User.ReadBasic.All` on the
MCP API, not the Cowork OAuth client, and preserves earlier request/proof files
in a separate `consent-profiles-state.json`. The default two-scope and optional
UserData/roster requests are unchanged. The delegated basic-profile permission
does not inherently require admin consent, but tenant policies may require it.
Review organizational requirements; no grant or sign-in reset is automatic.
See the official [permission reference](https://learn.microsoft.com/en-us/graph/permissions-reference#userreadbasicall)
and [limited member information](https://learn.microsoft.com/en-us/graph/api/group-list-transitivemembers?view=graph-rest-1.0).

### Policy table behavior

The Skill now prefers `list_policy_user_balances` after resolving the policy.
The server pages assignments/membership, deduplicates user GUIDs, retains source
groups and name provenance/conflicts, reads missing basic profiles once and
then collects each user's original service balance pages. Profile errors do
not suppress balance reads. Existing individual tools remain a sequential
fallback; connector access from scripts and parallel per-user calls are not
needed. A directory roster does not prove enforcement or policy-specific usage.

The tool accepts `policyId`, optional direct/transitive mode and an opaque
`continuationToken`. Continue sequentially even if a discovery page has no rows.
Tokens bind tenant/user/client/policy/mode, contain no credentials/customer
payload and expire after 15 minutes. Only the preceding response can be replayed
without rereading Graph; deduplicate replayed rows. Restart or another replica
invalidates tokens. This POC uses bounded memory, not a durable job store.

Each call permits at most eight upstream attempts, five completed rows, a
15-second end-to-end budget including queue/auth/network, and 256 KiB MCP tool
payload including both compatibility text and structured content encodings.
Limits are 20 workflows, 100 groups, 1,000 users, 1,000 collection pages,
2 MiB buffered state and 128 KiB per row. An oversized row is explicit and
can be read through the individual balance tool. Other exceeded workflow
limits fail explicitly rather than claim a complete inventory.

Inspect `status`, `rosterComplete`, failed-read counts, group errors and each
row's profile/balance statuses. `serviceBalancePages` preserves original Graph
wrappers, metadata, units, periods, missing quantities and observation times.
Empty/missing service records are not zero. `paused` reports Retry-After and
verified progress. Backend 0.5.1 advertises server-side continuation backoff:
continuations wait up to ten seconds within the existing call budget, with
no internal Graph retry loop. The Skill continues sequentially and stops after
three consecutive pauses without observable progress; longer waits are reported,
never shortened. Older/unknown backends require deliberate continuation after
waiting. The one-second request spacing is unchanged, with a two-second reserve
before new aggregate dispatches. Results are observations over time, not an
atomic snapshot.

Credit balances, consumption and limits are commercially rounded for display
to whole credits (halves away from zero). Raw API values retain their precision;
missing/null/error is unavailable, never zero. The final primary policy table
has one row per distinct user GUID, including failed reads. Other records,
periods or units are explained separately, never silently summed or duplicated.

The offline 53-user fixture finishes in 14 aggregate calls with one profile
lookup per distinct user, duplicate groups/users removed and multiple pages
preserved. This is a measurable local result, not a live latency or tenant
acceptance guarantee. Actual names still require authorized User.ReadBasic.All.

The user reports a successful **Cowork -> MCP -> OBO -> Graph** read on
2026-10-08. This clears the original connectivity prerequisite; the assistant
did not independently observe the response or verify both tools.

The [public Cost Management API overview](https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/api/admin-settings/cost-management/overview)
documented 22 operations when 0.6.0 was built and now documents 36 (usage
reports and credit requests were added). It supersedes the old private early-access inventory;
that ignored historical document is not redistributed or used as the current
contract. The initial audit found all seven existing tools represented in the
Skill, but only four of the 22 API operations implemented directly. Directory
membership, basic profiles and aggregation are supporting helpers, not three
additional operations in that denominator.

Source 0.6.0 adds seven reads and eleven optional mutations. The Skill uses the
same dynamic connector discovery; there is no separate static plugin action list.
See [public API coverage and optional writes](#public-api-coverage-and-optional-writes).
No anonymous MCP mode or app-only Graph fallback is introduced. Public
documentation and offline tests do not establish live tenant availability.

The [0.5.1 template ZIP](https://github.com/AndreasExner/Copilot-Credit-Management-MCP/releases/download/v0.5.1/copilot-credit-management-0.5.1-template.zip)
includes the corresponding integrated Skill without deployment identifiers.
See the [current release downloads](https://github.com/AndreasExner/Copilot-Credit-Management-MCP/releases/tag/v0.5.1)
for the template and SHA-256 checksum; the four historical versions remain
in the [previous release](https://github.com/AndreasExner/Copilot-Credit-Management-MCP/releases/tag/v0.4.0). Follow
the [local configuration and import instructions](cowork-plugin/README.md).
Template checks verify the exact placeholder locations and schema after
synthetic substitution; only the separately configured local ZIP is validated
as import-ready. Neither check establishes live Cowork acceptance.
The successful Cowork read is user-reported acceptance, not an independent
runtime certification by the assistant. Reload persistence remains unconfirmed.

Local protocol tests are not evidence of real Cowork authentication or Graph
access. The protected-resource metadata and the consent callback also do not
prove that consent has been granted.

### Local deployment state

Keep deployment evidence, real resource names, immutable image digests, consent
proof and OAuth registration identifiers under ignored `.azure` state. They
are not reusable configuration for another tenant. A successful evaluation
deployment does not certify a new tenant, consent grant or plugin installation.
The repository provides no public MCP service or authentication credentials.

### Additional UserData consent and acceptance

User service balances use `CopilotCostManagement-UserData.Read.All`; the two
original scopes do not replace it. Generate the administrator-review URL:

```powershell
pwsh -NoProfile -File .\scripts\New-GraphConsentUrl.ps1 `
  -McpPublicUrl $mcpPublicUrl `
  -IncludeUserServiceBalances
```

This requests the existing two reads plus UserData for the dedicated MCP API,
not the Cowork client. It prints a URL/state only and preserves original grant
proof in a separate pending-request file. Do not grant consent automatically.
No write, group-membership, assignment or Graph application permission is needed
by the user-service-balance tool alone. Existing Cowork token-store `Mcp.Read offline_access`
configuration stays unchanged.

After administrator review, update the plugin, reconnect if needed, start a new
Cowork task and request your own per-service balances or Cowork consumption.
Omit `userId` for yourself; another user requires a supplied Entra object GUID,
not an email/name lookup. User roles and tenant endpoint availability still
apply. The user reports the updated plugin working; no independently observed
UserData payload or additional grant is claimed.

The operator's consent metadata recheck on 2026-10-09 required interactive
Graph authentication after a CAE policy change; existing ARM access was usable.
No login reset or unrelated-account fallback was attempted.

### Policy roster consent and acceptance

The complete policy -> assigned groups -> group users -> service balances
workflow adds two delegated reads to the MCP API: 
`CopilotCostManagement-Assignment.Read.All` and `GroupMember.ReadBasic.All`.
Generate a review URL for the five read scopes:

```powershell
pwsh -NoProfile -File .\scripts\New-GraphConsentUrl.ps1 `
  -McpPublicUrl $mcpPublicUrl `
  -IncludePolicyRoster
```

The script does not grant consent or modify registrations. It preserves
original and UserData state in a separate `consent-roster-state.json` request.
Review as an authorized administrator. The Cowork OAuth client, token-store
reference and `Mcp.Read offline_access` do not change. No broader directory,
hidden-membership, application or write permissions are requested.

Update/import the locally configured 0.5.1 plugin after the matching backend
rollout, start a new Cowork task and request:
`Erstelle eine Tabelle aller User in Cowork Large, inkl. aktuellem Stand`.
The Skill prefers server-side aggregation, follows opaque continuations
sequentially and retains source groups, deduplicated GUIDs and errors. Names/UPNs
may be unavailable under least-privilege access; GUIDs remain usable.
Hidden or inaccessible groups and failed user reads must be reported explicitly.
User roles, tenant API availability and eligibility still apply.

Membership uses the official
[transitive members](https://learn.microsoft.com/en-us/graph/api/group-list-transitivemembers?view=graph-rest-1.0)
and [direct members](https://learn.microsoft.com/en-us/graph/api/group-list-members?view=graph-rest-1.0)
endpoints with user-only cast, `$count=true` and `ConsistencyLevel: eventual`.
Transitive mode includes nested users but does not prove which spending policy
effectively applies to them. State this mode and possible indexing lag.
The per-user balances are service data, not policy-specific financial totals.

Remembered Cowork UI discrepancy: 0.2.0 was observed as 2.0.0; the user also
reports 0.3.0 displayed as 3.0.0 and, on 2026-10-12, 0.4.0 displayed as 4.0.0.
The latter two are user-reported. Cause unknown; no 0.5.0 display is verified.
On 2026-10-21, after the 0.6.0 rollout, the user reported the plugin displaying
7.0.0. The configured ZIP manifest and deployed backend declare 0.6.0; the new
UI report is not independently inspected and does not establish the cause or
successful Graph acceptance.
Use the actual manifest version and do not change stable
app/OAuth IDs or apply a speculative version workaround.

### Public API coverage and optional writes

All paths below are relative to `/beta/copilot/costManagement`. GET-$ref
representations of group/recipient lists are variants, not extra operations.

| Resource | Read operations | Mutations |
| --- | --- | --- |
| Tenant credits | GET getTenantCreditBalance | None |
| Policies | List; get by opaque policy ID | Create (optional billingInstrument and initial groups); update; delete |
| Selected-groups audience | List assignedGroups, optionally references | Add/remove group reference |
| Service settings | List; get by service ID | Add setting; update state |
| Email threshold settings | Get | Upsert/update; delete configuration |
| Email recipients | List, optionally references | Add/remove user reference |
| User balance | Get by user GUID, optionally expand serviceBalances | None |
| User service balances | List; get by case-sensitive service ID | None |
| Usage records | List and get for user, group and service (one completed UTC day); funding records (one UTC month) | None |
| Per-user usage detail | Detail, per-service and per-session reads (window up to 24 hours) | None |
| Credit requests | List; get (strong ETag) | Update one request; batch decisions (1-100, not atomic) |
| **Total** | **23 reads** | **13 mutations** (36 operations) |

Existing directory/profile/aggregate helpers remain available in addition.
Tool inventory: all functions on (the feature-demo default) = 22 read tools,
the preparation tool and 13 mutation tools, 36 tools. Usage reports use six
consolidated tools: `list_usage_records` and `get_usage_record` (dimension
user, group or service), `list_funding_usage_records`, `get_user_usage_detail`,
`list_user_usage_services` and `list_user_usage_sessions`. Credit requests use
`list_credit_requests`, `get_credit_request`, `update_credit_request` and
`batch_record_credit_request_decisions`. With `ENABLE_USAGE_DETAIL_READS=false`
the three per-user detail tools disappear (19 read tools); with
`ENABLE_COST_MANAGEMENT_WRITES=false` the preparation and all mutation tools disappear.
Queries use operation-specific schemas: policy and service-balance filter
dialects differ. Supported initial select/top/count/orderby/filter options are
not added to a continuation; follow the entire returned nextLink unchanged,
including `$top`. The documented tenant-balance path has no function parentheses.
Usage reports take required time selectors that the service does not adjust:
exactly one completed UTC day, one UTC month for funding, and a window of at
most 24 hours (not crossing a UTC month boundary) for detail. The tools validate
these before calling Graph. A 404 `usageDataUnavailable` is neither zero consumption
nor proof that a user does not exist, and 503 is never zero.

All existing-policy and child/reference mutations require the current
parent-policy ETag in `If-Match`. Each change advances that ETag. A 412 conflict
requires re-reading state and a newly confirmed proposal, never wildcard
preconditions or silent replay. Credit requests use their own strong ETag
(weak ETags and `*` are rejected). Mutation transport failures can have an unknown
outcome; inspect authorized read-back before a newly approved attempt.

In this feature-demo configuration writes are **enabled by default** but still
need appropriate delegated Graph consent and a caller-bound expiring single-use
proposal confirmed for the exact action, target, values and ETag. Importing
the plugin, broad consent or a previous confirmation is not enough. The
[packaged write workflow](cowork-plugin/appPackage/skills/copilot-credit-management/references/write-workflows.md)
defines preparation, confirmation, execution and read-back sequences, and the
[usage report](cowork-plugin/appPackage/skills/copilot-credit-management/references/usage-reports.md)
and [credit request](cowork-plugin/appPackage/skills/copilot-credit-management/references/credit-requests.md)
workflows describe the new areas.

The runtime flags `ENABLE_COST_MANAGEMENT_WRITES` and `ENABLE_USAGE_DETAIL_READS`
default to `true`; only the exact value `false` switches a function family off.
Existing delegated `Mcp.Read` remains the transport admission scope; it is not
Graph write consent and there is no `Mcp.Write` scope. With writes on, allowed
connector clients and authorized signed-in users can request proposals, but
each mutation still needs its own delegated Graph write authorization and
confirmation token. Review that authority before leaving the demo defaults.
Both infrastructure entrypoints expose `enableCostManagementWrites` and
`enableUsageDetailReads` with a `true` default and forward them to the runtime
flags. Pass `false` for a restricted deployment; do not rely on a manual
environment edit that a later infrastructure rollout could overwrite.

Requests to `/mcp` are rate limited in two stages: per client IP before
authentication (default 120 per minute, `MCP_RATE_LIMIT_IP_PER_MINUTE`) and per
authenticated caller (default 120 per minute, `MCP_RATE_LIMIT_ACTOR_PER_MINUTE`).
Excess requests get HTTP 429 with `Retry-After`. The proxy depth for the client
address is `TRUST_PROXY_HOPS` (default 1, the Azure Container Apps ingress). Limits
are kept in memory per replica; a scaled-out deployment would need a shared store.
Health endpoints and the notice pages are not limited.

`prepare_cost_management_write({operation, parameters})` returns a preview,
consequences, confirmationToken and expiresAt. After the human confirms that
exact preview, the matching mutation receives identical parameters plus
confirmationToken and confirmed=true. Tokens are caller/client/action/payload/
ETag-bound, five-minute, process-local and consumed before dispatch. The flag
and token checks enforce the backend workflow; a token or model-supplied boolean
alone cannot attest that a human actually confirmed. Clients must perform that
interaction. Restarting invalidates proposals; no durable audit log is implied.
Pending proposals are bounded to 50 per tenant/user/client identity and 10,000
globally. Successful writes return the parent `etag` where available; a separate
`etagRefreshError` means the mutation was accepted but refreshing that metadata
failed. Do not repeat it; obtain fresh state before another proposal.

Consent preparation prints a review URL only; it never grants permissions:

```powershell
# Assignment read without directory membership or user-balance access:
$approvedMcpUrl = Read-Host 'Approved HTTPS MCP endpoint (ending in /mcp)'
pwsh -NoProfile -File .\scripts\New-GraphConsentUrl.ps1 -McpPublicUrl $approvedMcpUrl -IncludePolicyAssignments
# Request only the explicitly needed write family, or both flags if approved:
pwsh -NoProfile -File .\scripts\New-GraphConsentUrl.ps1 -McpPublicUrl $approvedMcpUrl -IncludePolicyWrites
pwsh -NoProfile -File .\scripts\New-GraphConsentUrl.ps1 -McpPublicUrl $approvedMcpUrl -IncludeAssignmentWrites
# Usage reports (service/funding plus user/group/detail), credit request reads and decisions:
pwsh -NoProfile -File .\scripts\New-GraphConsentUrl.ps1 -McpPublicUrl $approvedMcpUrl -IncludeReports
pwsh -NoProfile -File .\scripts\New-GraphConsentUrl.ps1 -McpPublicUrl $approvedMcpUrl -IncludeCreditRequests
pwsh -NoProfile -File .\scripts\New-GraphConsentUrl.ps1 -McpPublicUrl $approvedMcpUrl -IncludeCreditRequestWrites
```

The existing two default read scopes are unchanged. Policy/service/alert/
recipient writes use `CopilotCostManagement-Policy.ReadWrite.All`; audience
references use `CopilotCostManagement-Assignment.ReadWrite.All`. Service and
funding usage reports use `CopilotCostManagement-Reports.Read.All` (the reports
switch also requests `…UserData.Read.All` for user, group and detail reports),
credit request reads use `…CreditReq.Read.All` and decisions use
`…CreditReq.ReadWrite.All`. Read consent
and state files remain separate. Policy creation additionally requires the
signed-in user's Billing Administrator or Global Administrator role; credit
request decisions require the Global, Billing or AI Administrator role.

Limits use concrete limited/unlimited credit quantities; zero is not unlimited.
Audience is immutable, status/audit fields are server-managed and services are
disabled with PATCH, not DELETE. Last-group/last-enabled-service restrictions
are Graph preconditions. Alert PATCH merges omissions, rejects null and permits
thresholds=[]; deleting alert configuration retains recipient references.
Configure disabled alerts, add recipients, then separately confirm enabling.
Reference removal never deletes directory objects or membership.

No currency prices, invoices, purchases or invented policy-status action are
supported. Parent user balances cannot be listed tenant-wide. Preserve partial
evaluation, freshness, access decisions and unevaluatedServices rather than
turning unavailable data into zero. All operations remain beta, not production
supported. Local API parity does not imply live mutation or write acceptance.

Historical local 0.6.0 verification: all 295 backend tests and 31 package tests pass,
along with TypeScript typecheck/build, offline setup tests and diff checks.
The neutral six-file template passes manifest 1.29/archive validation and is
explicitly not import-ready until locally configured. Tests cover all API
routes, typed payloads, ETags, missing write consent, proposal isolation/
expiry/replay/concurrent use and mocked Graph lifecycle refusals. Those
refusals are enforced by Graph, not replaced by speculative client checks.
No real tenant mutation was performed by the assistant. The separately
authorized backend rollout and subsequent user-reported read/write acceptance
are recorded under Current delivery stage.

## Authentication

Two dedicated Entra registrations separate the Cowork OAuth client from the
MCP resource/middle tier. The API accepts only delegated v2 access tokens with
its client ID as audience, the configured tenant/issuer, an allowed connector
client, and `Mcp.Read`. Graph OBO always uses the validated caller assertion.

In `managed-identity` mode, the dedicated MCP registration trusts the existing
user-assigned identity's **principal ID**, with the exact tenant v2 issuer and
`api://AzureADTokenExchange` audience. The runtime obtains a managed-identity
token for `api://AzureADTokenExchange/.default` and supplies it as MSAL's
**client assertion**, not as the Graph token or the user's OBO assertion.
`acquireTokenOnBehalfOf` retains the validated signed-in user's token and the
requested delegated Graph scopes. There is no certificate, secret, Azure CLI
credential fallback or app-only Graph path.

A separate MSAL instance/cache is created per request. Managed-identity
assertion acquisition, OBO authentication and Graph requests share the same
deadline. Requests are serialized, queues are bounded, and subsequent calls
honor Graph `Retry-After`; no automatic Graph retry occurs.

| Backend configuration | Requirements |
|---|---|
| `OBO_AUTH_MODE=managed-identity` | `AZURE_CLIENT_ID` must identify the trusted user-assigned identity; omit both certificate settings |
| `OBO_AUTH_MODE=certificate` (legacy default) | Versioned `OBO_KEY_ID` and matching 40-hex `OBO_CERTIFICATE_THUMBPRINT`; production signing requires reachable Key Vault |

Both modes also require `ENTRA_TENANT_ID`, `MCP_API_CLIENT_ID`,
`MCP_ALLOWED_CLIENT_IDS` and the real HTTPS `/mcp` URL in `MCP_PUBLIC_URL`.
Mixed or incomplete credential configuration is rejected at startup. Local
development in federation mode still requires that exact managed identity;
an unrelated developer login cannot impersonate its trust.

The initial deployment operator is assigned to the connector enterprise app
and receives a **user-specific MCP scope grant**. This does not grant Graph
permissions organization-wide. Other authorized users can be assigned and
consented without changing the server. Directory roles and early-access
eligibility remain separate Graph prerequisites.

## Local verification

Requires Node.js 24, npm and PowerShell 7 for setup-script tests.

```powershell
npm ci --prefix .\mcp-server
npm run typecheck --prefix .\mcp-server
npm test --prefix .\mcp-server
npm run build --prefix .\mcp-server
pwsh -NoProfile -File .\scripts\tests\Setup.Tests.ps1
az bicep build --file .\infra\main.bicep --outfile .\.azure\compiled-main.json
az bicep build --file .\infra\app.bicep --outfile .\.azure\compiled-app.json
```

All tests are offline. Setup tests intercept every Azure CLI call, fail on
unknown commands and use temporary state. They never open a login or contact
Azure. Configuration errors report field names, not secret values.

## Deployment sequence

Environment-specific deployment plans and setup state are local under `.azure`
and deliberately excluded from this repository. Establish your own approved
tenant/subscription/region configuration before running any cloud operation.
The checked-in plugin manifest is unconfigured. Local packaging requires your
explicit approved tenant and plugin app ID plus an independently supplied OAuth
reference and endpoint. An OAuth reference is an identifier, not a transferable
credential or permission grant.

Deployment uses Azure CLI and Bicep with two phases. This preserves the existing,
unrelated `azd` login and avoids provisioning a publicly exposed placeholder
application. `azure.yaml` also describes an azd remote-build service, but it must
only be used after checking azd's own signed-in account and selecting the
approved subscription/tenant.

1. Check the Azure CLI identity, subscription, provider registrations, regional
   quota and subscription policies. Run infrastructure validation and what-if.
2. Provision the foundation with `backendImage` empty: dedicated resource group,
   Container Apps environment, private authenticated ACR, managed identity,
   Key Vault and Log Analytics. No MCP app is exposed at this step.
3. Use the foundation outputs to create the two dedicated Entra registrations:

   ```powershell
   .\scripts\Initialize-Entra.ps1 `
     -TenantId $tenantId -SubscriptionId $subscriptionId `
     -OperatorObjectId $operatorObjectId -EnvironmentName $environmentName `
     -McpPublicUrl $mcpPublicUrl
   ```

4. Trust the existing user-assigned identity on the dedicated MCP registration:

   ```powershell
   .\scripts\Initialize-Federation.ps1 `
     -TenantId $tenantId -SubscriptionId $subscriptionId `
     -ManagedIdentityResourceId $identityResourceId
   ```

   The script checks subscription, tenant, saved application and identity,
   reuses identical trust, and refuses conflicting trust without replacing
   credentials. It creates no secret, certificate or Graph consent.

5. Build only the server directory in the subscription's ACR:

   ```powershell
   az acr build --registry $registryName --image "ccm-mcp:$imageTag" .\mcp-server
   ```

   This needs no local Docker installation. ACR Tasks must be available in the
   subscription; a task restriction must be reported, not bypassed.

6. Validate and deploy `infra\app.bicep` at the existing resource-group scope
   using the resulting immutable image digest, real application IDs and
   `oboAuthMode=managed-identity`. This entrypoint references the existing
   environment, registry and identity without redeploying the foundation or
   vault. The shared app module also preserves the original foundation's
   explicit certificate path. The image starts as a non-root user. Ingress
   allows HTTPS only. Min/max replicas are initially 1/1.
7. Verify live health, OAuth metadata and rejection of unauthenticated MCP
   requests. Run `node dist/auth/probe.js` inside the actual container to verify
   identity federation against **this MCP API only** and rejection of the
   resulting app-only token by `/mcp`. The probe verifies the token signature,
   tenant, issuer, audience and client; it prints no tokens and requests no
   Graph token. It explicitly reports `delegatedGraphVerified: false`.
   Neither health nor this credential proof substitutes for a delegated read.
8. Print the dedicated middle-tier app's hidden-scope admin-consent URL:

   ```powershell
   .\scripts\New-GraphConsentUrl.ps1 -McpPublicUrl $mcpPublicUrl
   ```

   An authorized administrator must review the app identity and exactly the two
   read permissions before approving. Check returned errors, tenant and state
   against `.azure\consent-state.json`; do not trust `admin_consent=True` alone.
9. Configure the new Cowork OAuth client in Microsoft's OAuth token store. Create
   its expiring client secret through the approved administrative UI and enter
   it directly into the token store. Never place it in source, local state,
   scripts, logs or an app ZIP.
10. Finish the connector package with the real OAuth configuration ID, then
    verify Cowork sign-in, initialize, dynamic tool discovery and a Graph read.
    A Skills ZIP is not a substitute for a connector/plugin package.

### Cowork OAuth configuration

| Setting | Value |
|---|---|
| Authorize URL | `https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/authorize` |
| Token URL | `https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/token` |
| Client ID | New connector application ID, not the MCP API ID |
| Scope | `api://{apiClientId}/Mcp.Read offline_access` |
| Redirect URI | `https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect` |
| MCP endpoint | Real HTTPS endpoint ending in `/mcp` |

The connector must use the user's own sign-in. Neither a login hint nor the
deployment operator belongs in the final plugin. Select the current Cowork
organization/app restrictions in the administrative UI; do not infer them from
an older Teams manifest or the abandoned Skills importer.

## Operations and limits

- `/health/live` and `/health/ready` are minimal public process/configuration
  probes. Readiness is not a downstream Graph or backend-credential check.
- `/.well-known/oauth-protected-resource/mcp` publishes OAuth resource metadata.
- `/setup/consent/callback` is a public, non-mutating setup landing page; it never
  accepts tokens or treats query parameters as verified approval.
- `/about`, `/privacy` and `/terms` are public factual internal-evaluation
  notices for the plugin publisher links, not organization-approved legal
  policies or Microsoft endorsement. They do not call Graph, set cookies or
  reflect query parameters; live HTML/security-header checks passed.
- Every MCP method is authenticated before request-body parsing.
- Graph JSON responses are capped at 1 MiB and errors do not expose Graph's
  customer-specific messages or bearer tokens.
- The default call budget is 18 seconds, including queueing and authentication.
- Multi-replica/multi-revision operation is not yet certified. Storage-backed
  leases and atomic write proposals are required before enabling writes or
  scaling. Storage Table and runtime Application Insights instrumentation are
  deliberately deferred until the vertical-slice gate.
- Evaluation networking: ACR is publicly reachable but authenticated and its
  admin credentials are disabled. Key Vault uses RBAC and its public network
  access is disabled by inherited governance; federation does not access it.
  Private network integration and zone redundancy are not enabled in Stage A.
- Log Analytics has 30-day retention and a 0.5 GB/day ingestion cap. This cap is
  not a total Azure cost cap; resource charges continue independently.

### Optional certificate-mode rotation

This is not required for the selected federation mode. A legacy certificate
deployment must first provide authorized private connectivity to the vault and
run `Initialize-OboCertificate.ps1` explicitly. The six-month certificate does
not auto-renew. Before expiry, create a new
non-exportable certificate version, upload its public certificate to the same
MCP registration, then update both the pinned signing key URL and matching
thumbprint together. Verify a real delegated read before removing the previous
public certificate. Do not remove the old credential before the new revision
works. The setup script refuses certificates with fewer than 30 days remaining.

Only sanitized IDs/public certificate metadata are stored under ignored
`.azure` local state. Preserve this state to make setup reruns idempotent.
The excluded pre-existing test application is never reused or queried.

## Infrastructure sources

Infrastructure uses pinned Azure Verified Modules:

- [azd Container Apps stack 0.4.0](https://github.com/Azure/bicep-registry-modules/tree/main/avm/ptn/azd/container-apps-stack)
- [Container App 0.23.0](https://github.com/Azure/bicep-registry-modules/tree/main/avm/res/app/container-app)
- [Key Vault 0.14.2](https://github.com/Azure/bicep-registry-modules/tree/main/avm/res/key-vault/vault)
- [Log Analytics 0.16.1](https://github.com/Azure/bicep-registry-modules/tree/main/avm/res/operational-insights/workspace)
- [Managed identity 0.6.0](https://github.com/Azure/bicep-registry-modules/tree/main/avm/res/managed-identity/user-assigned-identity)

[Cowork plugin development](https://learn.microsoft.com/en-us/microsoft-365/copilot/cowork/cowork-plugin-development),
[Microsoft 365 OAuth configuration](https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/plugin-authentication-oauth)
and [Entra OBO](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-on-behalf-of-flow)
provide the public integration references. The confidential API guide is not
included in container build context or any public package.

## Repository publication boundaries

Source code, tests, dependency lockfile, infrastructure, packaging scripts,
plugin source/icons and documentation are included. Confidential API
documentation, local `.azure` state and validation environments, credentials,
installed dependencies and generated build outputs are excluded from Git.
Tenant-neutral template ZIPs and SHA-256 checksums are distributed as
[GitHub Release attachments](https://github.com/AndreasExner/Copilot-Credit-Management-MCP/releases/tag/v0.5.1),
not binary commits. Configured, import-ready ZIPs remain local and must not be
uploaded as neutral templates. The public templates intentionally retain
configuration markers and cannot be imported directly.

The current source and release attachments have been neutralized; older Git
commits still contain previously published deployment identifiers. No history
rewrite or credential rotation is performed by this cleanup.

## License

This project's original code and documentation are licensed under the
[MIT License](LICENSE), copyright 2026 Andreas Exner. Third-party dependencies
retain their respective licenses. The license does not cover the excluded
confidential API guide or grant access to Microsoft services; preview/API
terms and organizational requirements still apply.

[Managed-identity application federation](https://learn.microsoft.com/en-us/entra/workload-id/workload-identity-federation-config-app-trust-managed-identity)
documents the exact issuer/subject/audience trust.
