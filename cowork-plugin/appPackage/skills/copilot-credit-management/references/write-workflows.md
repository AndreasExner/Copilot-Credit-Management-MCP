# Optional write workflows

Prefer reads over changes. Discover the actual tools and their schemas in
this task; an older backend or one with writes switched off omits every write
tool. Do not bypass it using scripts, another connector, direct Graph calls or
credentials. Installation and Graph consent do not enable missing tools or
approve a change.

## Prepare, confirm, execute, verify

1. Establish the exact requested operation and target using authorized reads.
   Use returned policy IDs, group/user GUIDs and case-sensitive service IDs.
   For existing policies and every child/reference change, obtain the current
   parent-policy ETag. Never use a wildcard or an invented/reused ETag.
2. Prepare one typed change using `prepare_cost_management_write` with
   `operation` (the matching mutation tool name) and `parameters` (its typed
   arguments, excluding confirmation fields). Its returned
   proposal must bind the caller, operation, target, values and ETag. Show the
   actual preview and consequences to the user, including limits, audience,
   recipient/reference changes and irreversible deletion where relevant.
   Confirmation must identify exact mutation values: do not hide fractional
   input values behind the display-only whole-credit rounding rule.
3. Ask the user to explicitly confirm this exact proposal. Do not claim that
   the model, earlier consent, a policy description or a general goal is a
   confirmation. Do not prepare and execute in the same unattended step.
4. Only after confirmation, invoke the matching discovered mutation tool with
   identical prepared arguments, `confirmed: true` and `confirmationToken`,
   its returned expiring single-use proposal token. Never change the prepared
   payload or target. Expired, consumed or mismatched proposals require a new
   preview and new confirmation. Proposals expire after five minutes and are
   consumed before dispatch; they are not replay tokens, durable audit records
   or evidence that a human actually approved unless that confirmation occurred.
5. Read back the affected object/collection with the corresponding authorized
   read tool. Distinguish an accepted mutation from verified resulting state;
   provisioning may still be in progress. Report request IDs and new ETags.
   Read-back failure does not prove the write failed or succeeded as intended.

On a stale ETag (412), read current state, explain the conflict and prepare a new
proposal for fresh confirmation. Never automatically replay with a new ETag.
On ambiguous network outcomes, stop and read state before proposing another
attempt; do not blindly retry non-idempotent writes or report success. A 204
response is an accepted empty success, not a JSON parse failure.
Transport errors use `graph_network_error` or `graph_timeout`. A successful
mutation can separately report `etagRefreshError` when fetching the new parent
ETag fails: do not repeat that accepted change. Read the policy again before
preparing the next operation.

## Policy lifecycle

Create uses a concrete all-users or selected-groups policy type, displayName,
periodLimit, perUserLimit and serviceSettings. Names contain 10-64 letters,
digits or spaces. Quantity types distinguish limited (numeric value, including
zero) and unlimited; both use copilotCredit. Never convert zero to unlimited.
Do not round mutation inputs using the display-only whole-credit rule.

The create body requires `@odata.type` equal to
`#microsoft.graph.allUsersSpendingPolicy` or
`#microsoft.graph.selectedGroupsSpendingPolicy`, plus the fields above.
`serviceSettings` is an array of `{serviceId,state}` objects. Optional
`billingMethods` uses the discovered flag-string schema, including allowed
combined values. A limited quantity is
`{"@odata.type":"#microsoft.graph.limitedCostManagementQuantity","value":0,"unit":"copilotCredit"}`;
an unlimited quantity is
`{"@odata.type":"#microsoft.graph.unlimitedCostManagementQuantity","unit":"copilotCredit"}`.
Never add value to an unlimited quantity or send nonfinite/negative limits.
Policy updates accept a nonempty subset of displayName, periodLimit,
perUserLimit and billingMethods, plus billingInstrument only in the case below.

Optional `billingInstrument` names the Azure billing target of a pay-as-you-go
policy: `billingSubscriptionId`, `billingResourceGroup` and `billingRegion`, all
required and non-null if the object is supplied. It applies only when
`billingMethods` includes `payAsYouGo`. Never send the computed
`billingResourceId` or `provisioningStatus`. On update it is required only when
`billingMethods` changes from a value without `payAsYouGo` to one that includes
it; instrument-only updates and replacing an existing instrument are not
allowed. The service creates the Power Platform account; read `provisioningStatus`
afterwards (its absence is not success) and tell the user that charges arise in
that Azure subscription. Updates are refused while a policy is provisioning or
failed (`policyNotEditableWhilePending`).

A selected-groups policy may carry its initial `assignedGroups` in the create
body using the discovered schema; this also needs the assignment write consent.
The public documentation names this option but does not specify its body format,
so it is untested against Graph: if it is rejected, create the policy without
groups and use the separate group operation. Omitting them creates a disabled
policy without an audience. Prefer the separate
group operations when the user wants to confirm each audience change.

Audience type is immutable after creation. Status/audit fields are managed by
Graph; there is no policy enable/disable tool. New policies are disabled; group
linking can activate an eligible selected-groups policy. Observe provisioning
status and Graph precondition errors rather than forcing state transitions.
Creation additionally requires Billing Administrator or Global Administrator
at runtime. A write scope alone does not establish that role.

Updates change only supported supplied fields. Deletes remove the policy, not
directory groups/users or credits. Verify deletion with authorized reads and
distinguish a missing object from a forbidden/unavailable read.

## Groups and services

Add/remove only assigned-group references on a selected-groups policy. Removing
a reference must use the policy's /$ref operation, never delete a group or modify
its membership. Graph rejects removal of the last assigned group.

Add one service setting or update its enabled/disabled state. There is no
service DELETE operation. Graph rejects disabling the last enabled service.
Do not bypass lifecycle constraints after a 409 or other rejected request.

## Alerts and recipients

Configure alerts after policy creation, not inline in the create body:
prepare/confirm disabled settings, then each valid directory-user recipient
reference, then a separate confirmed enable operation.

PATCH upserts and merges omitted properties; explicit null is invalid.
thresholds=[] clears thresholds. Percentage thresholds are integers 1-100;
absolute thresholds are positive values with unit copilotCredit and their
concrete threshold type. Alerts notify only and never increase a spending limit.

Enabling without recipients and removing the last recipient while enabled are
rejected. Recipient operations change references, never users. Deleting alert
configuration retains recipient references; disclose that consequence and read
the recipients separately when verifying.

## Credit request decisions

`update_credit_request` and `batch_record_credit_request_decisions` use this same
pipeline but a strong ETag per request, not the parent-policy ETag. Follow
[credit requests](credit-requests.md) for reading, per-item results of a
non-atomic batch and the rule that approval does not itself assign credits.

## Permissions

Policy/settings/alert/recipient changes use delegated
CopilotCostManagement-Policy.ReadWrite.All; assigned-group reference changes use
CopilotCostManagement-Assignment.ReadWrite.All; credit request decisions use
CopilotCostManagement-CreditReq.ReadWrite.All. Appropriate runtime roles,
server-side write authorization and explicit proposal confirmation are separate
requirements. Existing read consent need not include any write scope.
The API is beta and not supported for production.

## Public reference

[Microsoft 365 Copilot Cost Management API overview](https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/api/admin-settings/cost-management/overview)
is the current public contract; old early-access inventories are historical.
