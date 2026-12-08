#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][uri]$McpPublicUrl,
    [switch]$IncludeUserServiceBalances,
    [switch]$IncludePolicyRoster,
    [switch]$IncludeUserProfiles,
    [switch]$IncludePolicyAssignments,
    [switch]$IncludePolicyWrites,
    [switch]$IncludeAssignmentWrites,
    [switch]$IncludeReports,
    [switch]$IncludeCreditRequests,
    [switch]$IncludeCreditRequestWrites
)
. "$PSScriptRoot\Azure-Helpers.ps1"
if ($McpPublicUrl.Scheme -ne 'https' -or $McpPublicUrl.AbsolutePath -ne '/mcp' -or
    $McpPublicUrl.UserInfo -or $McpPublicUrl.Query -or $McpPublicUrl.Fragment) {
    throw 'McpPublicUrl must be the exact HTTPS /mcp endpoint.'
}
$root = Split-Path $PSScriptRoot -Parent
$identity = Get-Content -LiteralPath (Join-Path $root '.azure\identity.json') -Raw |
    ConvertFrom-Json -AsHashtable
$state = [guid]::NewGuid().ToString('N')
$scopes = @(
    'https://graph.microsoft.com/CopilotCostManagement.Read.All'
    'https://graph.microsoft.com/CopilotCostManagement-Policy.Read.All'
)
if ($IncludeUserServiceBalances -or $IncludePolicyRoster) {
    $scopes += 'https://graph.microsoft.com/CopilotCostManagement-UserData.Read.All'
}
if ($IncludeReports) {
    $scopes += 'https://graph.microsoft.com/CopilotCostManagement-Reports.Read.All'
    if ($scopes -notcontains 'https://graph.microsoft.com/CopilotCostManagement-UserData.Read.All') {
        $scopes += 'https://graph.microsoft.com/CopilotCostManagement-UserData.Read.All'
    }
}
if ($IncludeCreditRequests -or $IncludeCreditRequestWrites) {
    $scopes += 'https://graph.microsoft.com/CopilotCostManagement-CreditReq.Read.All'
}
if ($IncludeCreditRequestWrites) {
    $scopes += 'https://graph.microsoft.com/CopilotCostManagement-CreditReq.ReadWrite.All'
}
if ($IncludePolicyRoster -or $IncludePolicyAssignments) {
    $scopes += 'https://graph.microsoft.com/CopilotCostManagement-Assignment.Read.All'
}
if ($IncludePolicyRoster) {
    $scopes += 'https://graph.microsoft.com/GroupMember.ReadBasic.All'
}
if ($IncludeUserProfiles) {
    $scopes += 'https://graph.microsoft.com/User.ReadBasic.All'
}
if ($IncludePolicyWrites) {
    $scopes += 'https://graph.microsoft.com/CopilotCostManagement-Policy.ReadWrite.All'
}
if ($IncludeAssignmentWrites) {
    $scopes += 'https://graph.microsoft.com/CopilotCostManagement-Assignment.ReadWrite.All'
}
$parameters = [ordered]@{
    client_id = $identity.api.clientId
    scope = $scopes -join ' '
    redirect_uri = [uri]::new($McpPublicUrl, '/setup/consent/callback').AbsoluteUri
    state = $state
}
$query = ($parameters.GetEnumerator() | ForEach-Object {
    $_.Key + '=' + [uri]::EscapeDataString([string]$_.Value)
}) -join '&'
$stateFile = if ($IncludePolicyWrites -and $IncludeAssignmentWrites) { 'consent-writes-state.json' }
    elseif ($IncludeCreditRequestWrites) { 'consent-credit-request-writes-state.json' }
    elseif ($IncludeCreditRequests) { 'consent-credit-requests-state.json' }
    elseif ($IncludeReports) { 'consent-reports-state.json' }
    elseif ($IncludePolicyWrites) { 'consent-policy-writes-state.json' }
    elseif ($IncludeAssignmentWrites) { 'consent-assignment-writes-state.json' }
    elseif ($IncludeUserProfiles) { 'consent-profiles-state.json' }
    elseif ($IncludePolicyRoster) { 'consent-roster-state.json' }
    elseif ($IncludePolicyAssignments) { 'consent-assignments-state.json' }
    elseif ($IncludeUserServiceBalances) { 'consent-userdata-state.json' }
    else { 'consent-state.json' }
Save-ProjectState -Path (Join-Path $root ".azure\$stateFile") -State @{
    expectedState = $state
    tenantId = $identity.tenantId
    clientId = $identity.api.clientId
    createdAt = [datetime]::UtcNow.ToString('o')
    requestedScopes = $scopes
}
"https://login.microsoftonline.com/$($identity.tenantId)/v2.0/adminconsent?$query"
"Expected state: $state"
$permissionKind = if ($IncludePolicyWrites -or $IncludeAssignmentWrites -or $IncludeCreditRequestWrites) { 'read and explicitly requested write' } else { 'read' }
"This only prints a URL. An authorized administrator must review and approve the $($scopes.Count) delegated $permissionKind permissions."
if ($IncludePolicyWrites -or $IncludeAssignmentWrites -or $IncludeCreditRequestWrites) {
    'Graph consent alone does not enable MCP writes or confirm a mutation. Policy creation additionally requires the Billing Administrator or Global Administrator directory role at runtime. Credit request decisions require the Global, Billing or AI Administrator role.'
}
