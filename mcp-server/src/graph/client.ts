import type { Config } from "../config.js";
import type { Actor } from "../auth/validate-token.js";
import type { GetGraphToken } from "../auth/graph-obo.js";
import { z } from "zod";
import { ServiceError } from "../errors.js";
import { RequestQueue } from "./request-queue.js";
import {
  policyQuerySchema, serviceBalanceQuerySchema, selectQuerySchema, userBalanceQuerySchema,
  creditRequestQuerySchema, queryUrl, resourceId, writeSchemas,
  type CreditRequestQuery, type PolicyQuery, type ServiceBalanceQuery, type SelectQuery, type UserBalanceQuery,
  type WriteOperation, type WriteParameters,
} from "./contracts.js";

export const graphBaseUrl = "https://graph.microsoft.com/beta/copilot/costManagement";
const maximumResponseBytes = 1024 * 1024;
const objectGuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const userBasicProfileSchema = z.object({
  id: z.string().uuid(),
  displayName: z.string().nullable().optional(),
  userPrincipalName: z.string().nullable().optional(),
});

export interface GraphResult {
  data: unknown;
  requestId?: string;
  etag?: string;
  etagRefreshError?: ReturnType<ServiceError["toJSON"]>;
  timestamp: string;
}

export function readPageUrl(path: string, nextLink: string | undefined, policies: boolean, caseInsensitive = !policies): string {
  if (!nextLink) return `https://graph.microsoft.com${path}`;
  if (nextLink.length > 16000) throw new ServiceError("invalid_next_link", "The continuation URL is too long.", 400);
  let url;
  try {
    url = new URL(nextLink);
  } catch {
    throw new ServiceError("invalid_next_link", "The continuation URL is invalid.", 400);
  }
  if (
    url.protocol !== "https:" ||
    url.hostname !== "graph.microsoft.com" ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    (url.pathname !== path && (!caseInsensitive || url.pathname.toLowerCase() !== path.toLowerCase()))
  ) {
    throw new ServiceError("invalid_next_link", policies
      ? "Only Graph policy continuation URLs are accepted."
      : "Only Graph continuation URLs for the requested resource are accepted.", 400);
  }
  return nextLink;
}

function pageQuery(url: string, nextLink: string | undefined, query: PolicyQuery | ServiceBalanceQuery): string {
  if (nextLink && Object.values(query).some((value) => value !== undefined)) {
    throw new ServiceError("invalid_query", "Do not combine nextLink with initial query options.", 400);
  }
  return nextLink ? url : queryUrl(url, query);
}

export function policyPageUrl(nextLink?: string, query: PolicyQuery = {}): string {
  return pageQuery(readPageUrl("/beta/copilot/costManagement/spendingPolicies", nextLink, true),
    nextLink, policyQuerySchema.parse(query));
}

export function userServiceBalancePageUrl(userId: string, nextLink?: string, query: ServiceBalanceQuery = {}): string {
  if (!objectGuid.test(userId)) {
    throw new ServiceError("invalid_user_id", "An Entra user object GUID is required, not a name or email address.", 400);
  }
  return pageQuery(readPageUrl(`/beta/copilot/costManagement/userBalances/${userId}/serviceBalances`, nextLink, false),
    nextLink, serviceBalanceQuerySchema.parse(query));
}

export function userBasicProfileUrl(userId: string): string {
  if (!objectGuid.test(userId)) {
    throw new ServiceError("invalid_user_id", "An Entra user object GUID is required, not a name or email address.", 400);
  }
  return `https://graph.microsoft.com/v1.0/users/${userId}?$select=id,displayName,userPrincipalName`;
}

export function validateUserBasicProfile(data: unknown, userId: string) {
  const profile = userBasicProfileSchema.safeParse(data);
  if (!profile.success || profile.data.id.toLowerCase() !== userId.toLowerCase()) {
    throw new ServiceError("invalid_graph_profile", "Graph returned an invalid or mismatched user profile.", 502);
  }
  return profile.data;
}

export function policyAssignedGroupsPageUrl(policyId: string, nextLink?: string, references = false): string {
  if (!policyId || policyId.length > 256 || /[\u0000-\u001f\u007f/\\?#]/.test(policyId) ||
      policyId === "." || policyId === "..") {
    throw new ServiceError("invalid_policy_id", "Use the policy identifier returned by the spending-policy list.", 400);
  }
  const path = `/beta/copilot/costManagement/spendingPolicies/${encodeURIComponent(policyId)}` +
    `/microsoft.graph.selectedGroupsSpendingPolicy/assignedGroups${references ? "/$ref" : ""}`;
  return readPageUrl(path, nextLink, false, false);
}

export function policyUrl(policyId: string): string {
  return `${graphBaseUrl}/spendingPolicies/${encodeURIComponent(resourceId.parse(policyId))}`;
}

export function creditRequestUrl(requestId: string): string {
  return `${graphBaseUrl}/creditRequests/${encodeURIComponent(resourceId.parse(requestId))}`;
}

export function creditRequestsPageUrl(nextLink?: string, query: CreditRequestQuery = {}): string {
  const url = readPageUrl("/beta/copilot/costManagement/creditRequests", nextLink, false);
  if (nextLink) {
    if (Object.values(query).some((value) => value !== undefined)) {
      throw new ServiceError("invalid_query", "Do not combine nextLink with initial query options.", 400);
    }
    return url;
  }
  const { state, serviceId, ...options } = creditRequestQuerySchema.parse(query);
  const filter = [
    state ? `state eq '${state}'` : undefined,
    serviceId ? `serviceId eq '${serviceId}'` : undefined,
  ].filter((clause) => clause !== undefined).join(" and ");
  return queryUrl(url, { ...options, ...(filter ? { filter } : {}) });
}

function userBalanceUrl(userId: string): string {
  if (!objectGuid.test(userId)) throw new ServiceError("invalid_user_id", "An Entra user object GUID is required.", 400);
  return `${graphBaseUrl}/userBalances/${userId}`;
}

export function groupUsersPageUrl(groupId: string, transitive: boolean, nextLink?: string): string {
  if (!objectGuid.test(groupId)) {
    throw new ServiceError("invalid_group_id", "An Entra group object GUID is required.", 400);
  }
  const path = `/v1.0/groups/${groupId}/${transitive ? "transitiveMembers" : "members"}/microsoft.graph.user`;
  const url = readPageUrl(path, nextLink, false);
  return nextLink ? url : `${url}?$count=true&$select=id,displayName,userPrincipalName`;
}

function retryAfterSeconds(header: string | null): number | undefined {
  if (!header) return undefined;
  if (/^\d+$/.test(header)) return Math.max(1, Number(header));
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(1, Math.ceil((date - Date.now()) / 1000)) : undefined;
}

function graphErrorCode(data: unknown): string {
  if (typeof data !== "object" || data === null || !("error" in data)) return "graph_error";
  const error = data.error;
  if (typeof error !== "object" || error === null || !("code" in error)) return "graph_error";
  return typeof error.code === "string" && /^[\w.-]{1,100}$/.test(error.code)
    ? error.code : "graph_error";
}

function graphInnerError(data: unknown): Record<string, unknown> | undefined {
  if (!data || typeof data !== "object" || !("error" in data) || !data.error || typeof data.error !== "object") return undefined;
  const inner = "innerError" in data.error ? data.error.innerError
    : "innererror" in data.error ? data.error.innererror : undefined;
  function diagnostics(value: unknown, depth = 0): Record<string, unknown> | undefined {
    if (!value || typeof value !== "object" || depth > 4) return undefined;
    const result: Record<string, unknown> = {};
    for (const key of ["code", "request-id", "client-request-id", "requestId", "date"]) {
      const field = (value as Record<string, unknown>)[key];
      if (typeof field === "string" && field.length <= 256) result[key] = field;
    }
    const nested = diagnostics((value as Record<string, unknown>).innerError, depth + 1);
    if (nested) result.innerError = nested;
    return Object.keys(result).length ? result : undefined;
  }
  return diagnostics(inner);
}

function failureMessage(status: number, code: string, method: string): string {
  if (status === 412) {
    return "The ETag is stale (HTTP 412). Read fresh state and prepare and explicitly confirm a new mutation; do not retry blindly.";
  }
  if (status === 428) {
    return "Graph requires an If-Match precondition (HTTP 428 preconditionRequired). Read the resource and prepare a new mutation with its current ETag.";
  }
  if (status === 409 || /^invalid(?:State)?Transition$/i.test(code)) {
    return "The resource state does not allow this change (HTTP 409 / invalidTransition). For credit requests only pending can move to approved or rejected; read the current state first and do not retry blindly.";
  }
  if (status === 404 && code === "usageDataUnavailable") {
    return "No usage is represented for this key and period (usageDataUnavailable). This is not proof of zero consumption or of whether the user, group or service exists.";
  }
  if (status === 503 && code === "sourceUnavailable") {
    return "The usage source failed (sourceUnavailable). Do not treat this as zero consumption; retry later.";
  }
  if (status === 503 && code === "serviceNotAvailable") {
    return method === "GET"
      ? "The Copilot cost-management service is temporarily unavailable (serviceNotAvailable). The data was not read; retry later."
      : "The Copilot cost-management service is temporarily unavailable (serviceNotAvailable). Read current state before preparing another mutation; do not retry blindly.";
  }
  return `Microsoft Graph returned HTTP ${status}. Check permission, consent, user role and endpoint availability.`;
}

function responseEtag(response: Response, data: unknown): { etag?: string } {
  const header = response.headers.get("etag");
  if (header) return { etag: header };
  if (data && typeof data === "object" && "@odata.etag" in data && typeof data["@odata.etag"] === "string") {
    return { etag: data["@odata.etag"] };
  }
  return {};
}

async function readJson(response: Response): Promise<unknown> {
  const stream = response.body;
  if (!stream) return null;
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maximumResponseBytes) {
        await reader.cancel();
        throw new ServiceError("response_too_large", "The Graph response exceeds the supported size.", 502);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    throw new ServiceError("invalid_graph_response", "Graph returned an invalid JSON response.", 502);
  }
}

export class GraphClient {
  private readonly queue: RequestQueue;

  constructor(
    private readonly config: Config,
    private readonly getToken: GetGraphToken,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    this.queue = new RequestQueue(config.graphMinIntervalMs, config.graphMaxQueue);
  }

  async get(actor: Actor, uri: string, scope: string, consistencyLevel?: "eventual",
    overallDeadline?: number): Promise<GraphResult> {
    return this.request(actor, uri, scope, "GET", undefined, undefined, consistencyLevel, overallDeadline);
  }

  getSpendingPolicy(actor: Actor, policyId: string, query: SelectQuery = {}) {
    return this.get(actor, queryUrl(policyUrl(policyId), selectQuerySchema.parse(query)), "CopilotCostManagement-Policy.Read.All");
  }

  listPolicyServiceSettings(actor: Actor, policyId: string, query: SelectQuery = {}, nextLink?: string) {
    const path = new URL(`${policyUrl(policyId)}/serviceSettings`).pathname;
    const url = readPageUrl(path, nextLink, false, false);
    return this.get(actor, pageQuery(url, nextLink, selectQuerySchema.parse(query)), "CopilotCostManagement-Policy.Read.All");
  }

  getPolicyServiceSetting(actor: Actor, policyId: string, serviceId: string, query: SelectQuery = {}) {
    return this.get(actor, queryUrl(`${policyUrl(policyId)}/serviceSettings/${encodeURIComponent(resourceId.parse(serviceId))}`,
      selectQuerySchema.parse(query)), "CopilotCostManagement-Policy.Read.All");
  }

  getPolicyAlertSettings(actor: Actor, policyId: string, query: SelectQuery = {}) {
    return this.get(actor, queryUrl(`${policyUrl(policyId)}/emailThresholdSettings`, selectQuerySchema.parse(query)),
      "CopilotCostManagement-Policy.Read.All");
  }

  listPolicyAlertRecipients(actor: Actor, policyId: string, references = false, nextLink?: string) {
    const path = new URL(`${policyUrl(policyId)}/emailThresholdSettings/recipients${references ? "/$ref" : ""}`).pathname;
    return this.get(actor, readPageUrl(path, nextLink, false, false), "CopilotCostManagement-Policy.Read.All");
  }

  getUserBalance(actor: Actor, userId: string, query: UserBalanceQuery = {}) {
    return this.get(actor, queryUrl(userBalanceUrl(userId), userBalanceQuerySchema.parse(query)),
      "CopilotCostManagement-UserData.Read.All");
  }

  getUserServiceBalance(actor: Actor, userId: string, serviceId: string, query: SelectQuery = {}) {
    return this.get(actor, queryUrl(`${userBalanceUrl(userId)}/serviceBalances/${encodeURIComponent(resourceId.parse(serviceId))}`,
      selectQuerySchema.parse(query)), "CopilotCostManagement-UserData.Read.All");
  }

  listCreditRequests(actor: Actor, query: CreditRequestQuery = {}, nextLink?: string) {
    return this.get(actor, creditRequestsPageUrl(nextLink, query), "CopilotCostManagement-CreditReq.Read.All");
  }

  getCreditRequest(actor: Actor, requestId: string, query: Pick<CreditRequestQuery, "select"> = {}) {
    return this.get(actor, queryUrl(creditRequestUrl(requestId), creditRequestQuerySchema.pick({ select: true }).parse(query)),
      "CopilotCostManagement-CreditReq.Read.All");
  }

  async write<O extends WriteOperation>(actor: Actor, operation: O, input: WriteParameters<O>): Promise<GraphResult> {
    if (this.config.enableCostManagementWrites !== true) {
      throw new ServiceError("writes_disabled", "Cost management writes are disabled by server configuration.", 403);
    }
    const parameters = writeSchemas[operation].parse(input);
    const creditScope = "CopilotCostManagement-CreditReq.ReadWrite.All";
    if (operation === "update_credit_request" && "requestId" in parameters && "state" in parameters) {
      return this.request(actor, creditRequestUrl(parameters.requestId), creditScope, "PATCH",
        { state: parameters.state }, parameters.etag);
    }
    if (operation === "batch_record_credit_request_decisions" && "requests" in parameters) {
      // Per-item results are returned to the caller; a partial failure is never retried automatically.
      return this.request(actor, `${graphBaseUrl}/creditRequests/batchRecordDecisions`, creditScope, "POST",
        { requests: parameters.requests });
    }
    const parent = "policyId" in parameters ? policyUrl(parameters.policyId) : `${graphBaseUrl}/spendingPolicies`;
    let uri = parent;
    let method: "POST" | "PATCH" | "DELETE";
    let body: unknown = "body" in parameters ? parameters.body : undefined;
    let assignment = false;
    let scopes = ["CopilotCostManagement-Policy.ReadWrite.All"];
    switch (operation) {
      case "create_spending_policy":
        method = "POST";
        if (body && typeof body === "object" && "assignedGroups" in body && Array.isArray(body.assignedGroups) &&
          body.assignedGroups.length > 0) {
          scopes = [...scopes, "CopilotCostManagement-Assignment.ReadWrite.All"];
        }
        break;
      case "update_spending_policy": method = "PATCH"; break;
      case "delete_spending_policy": method = "DELETE"; break;
      case "add_policy_assigned_group":
      case "remove_policy_assigned_group": {
        if (!("groupId" in parameters)) throw new ServiceError("invalid_parameters", "groupId is required.", 400);
        assignment = true;
        method = operation === "add_policy_assigned_group" ? "POST" : "DELETE";
        uri += "/microsoft.graph.selectedGroupsSpendingPolicy/assignedGroups" +
          (method === "POST" ? "/$ref" : `/${parameters.groupId}/$ref`);
        body = method === "POST" ? { "@odata.id": `https://graph.microsoft.com/beta/groups/${parameters.groupId}` } : undefined;
        break;
      }
      case "create_policy_service_setting": method = "POST"; uri += "/serviceSettings"; break;
      case "update_policy_service_setting":
        if (!("serviceId" in parameters) || typeof parameters.serviceId !== "string") throw new ServiceError("invalid_parameters", "serviceId is required.", 400);
        method = "PATCH"; uri += `/serviceSettings/${encodeURIComponent(parameters.serviceId)}`; break;
      case "update_policy_alert_settings": method = "PATCH"; uri += "/emailThresholdSettings"; break;
      case "delete_policy_alert_settings": method = "DELETE"; uri += "/emailThresholdSettings"; break;
      case "add_policy_alert_recipient":
      case "remove_policy_alert_recipient": {
        if (!("userId" in parameters)) throw new ServiceError("invalid_parameters", "userId is required.", 400);
        method = operation === "add_policy_alert_recipient" ? "POST" : "DELETE";
        uri += "/emailThresholdSettings/recipients" +
          (method === "POST" ? "/$ref" : `/${parameters.userId}/$ref`);
        body = method === "POST" ? { "@odata.id": `https://graph.microsoft.com/beta/users/${parameters.userId}` } : undefined;
        break;
      }
      default: throw new ServiceError("invalid_operation", "Unsupported cost management write.", 400);
    }
    const scope = assignment ? "CopilotCostManagement-Assignment.ReadWrite.All" : "CopilotCostManagement-Policy.ReadWrite.All";
    const result = await this.request(actor, uri, assignment ? [scope] : scopes, method, body,
      "etag" in parameters ? parameters.etag : undefined);
    // A successful write must never be repeated because a subsequent ETag refresh failed.
    if (!result.etag && "policyId" in parameters && operation !== "delete_spending_policy") {
      try {
        const refreshed = await this.get(actor, parent, assignment ? "CopilotCostManagement-Policy.Read.All" : scope);
        if (refreshed.etag) result.etag = refreshed.etag;
        else result.etagRefreshError = new ServiceError("missing_etag", "Read the parent policy before another mutation.", 502).toJSON();
      } catch (error) {
        result.etagRefreshError = error instanceof ServiceError ? error.toJSON()
          : new ServiceError("etag_refresh_failed", "Write succeeded; read the parent policy before another mutation.", 502).toJSON();
      }
    }
    return result;
  }

  private async request(actor: Actor, uri: string, scope: string | string[], method: "GET" | "POST" | "PATCH" | "DELETE",
    body?: unknown, etag?: string, consistencyLevel?: "eventual", overallDeadline?: number): Promise<GraphResult> {
    const deadline = Math.min(Date.now() + this.config.graphTimeoutMs, overallDeadline ?? Infinity);
    if (deadline <= Date.now()) {
      throw new ServiceError("graph_timeout", "The Graph request has no remaining time budget.", 504);
    }
    const signal = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
    const scopes = (Array.isArray(scope) ? scope : [scope]).map((item) => `https://graph.microsoft.com/${item}`);
    return this.queue.run(async () => {
      try {
        const token = await this.getToken(actor, scopes, signal);
        if (signal.aborted) {
          throw new ServiceError("graph_timeout", "Graph authentication exceeded the request time budget.", 504);
        }
        const response = await this.fetcher(uri, {
          method,
          redirect: "error",
          headers: {
            authorization: `Bearer ${token}`, accept: "application/json",
            ...(consistencyLevel ? { ConsistencyLevel: consistencyLevel } : {}),
            ...(body !== undefined ? { "content-type": "application/json" } : {}),
            ...(etag ? { "If-Match": etag } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          signal,
        });
        const data = response.status === 204 ? null : await readJson(response);
        const requestId = response.headers.get("request-id") ?? undefined;
        if (!response.ok) {
          const retryAfter = retryAfterSeconds(response.headers.get("retry-after"));
          if (response.status === 429 || response.status === 503) {
            this.queue.defer(retryAfter ?? 5);
          }
          throw new ServiceError(
            graphErrorCode(data),
            failureMessage(response.status, graphErrorCode(data), method),
            response.status,
            retryAfter,
            requestId,
            graphInnerError(data),
          );
        }
        return {
          data,
          ...(requestId ? { requestId } : {}),
          ...responseEtag(response, data),
          timestamp: new Date().toISOString(),
        };
      } catch (error) {
        if (error instanceof ServiceError) throw error;
        throw new ServiceError(
          signal.aborted ? "graph_timeout" : "graph_network_error",
          method !== "GET"
            ? "The Graph mutation response was not received. Its outcome may be unknown; inspect current state before preparing and confirming another mutation. Do not retry blindly."
            : signal.aborted ? "The Graph request exceeded its time budget." : "The Graph connection failed.",
          signal.aborted ? 504 : 502,
        );
      }
    }, deadline);
  }
}
