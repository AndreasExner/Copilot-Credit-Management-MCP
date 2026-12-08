import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Actor } from "../auth/validate-token.js";
import type { GraphClient, GraphResult } from "../graph/client.js";
import { creditRequestQuerySchema, creditRequestSelectSchema, resourceId, selectQuerySchema, userBalanceQuerySchema } from "../graph/contracts.js";
import { safeError } from "../errors.js";

const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const policy = { policyId: resourceId };
const nextLink = z.string().max(16000).optional();
const userId = z.string().uuid().optional().describe("Omit for the signed-in caller.");

async function result(read: () => Promise<GraphResult>) {
  try {
    const output = await read();
    return { content: [{ type: "text" as const, text: JSON.stringify(output) }], structuredContent: { ...output } };
  } catch (error) {
    return { isError: true, content: [{ type: "text" as const, text: JSON.stringify(safeError(error).toJSON()) }] };
  }
}

export function registerCostManagementReads(server: McpServer, actor: Actor, graph: GraphClient) {
  server.registerTool("get_spending_policy", {
    description: "Read a spending policy and its ETag. Read child settings separately. Use this parent-policy ETag for all existing-resource mutations.",
    inputSchema: { ...policy, ...selectQuerySchema.shape }, annotations,
  }, ({ policyId, ...query }) => result(() => graph.getSpendingPolicy(actor, policyId, query)));
  server.registerTool("list_policy_service_settings", {
    description: "Read one page of a policy's service settings. Service IDs are case-sensitive categories, not GUIDs.",
    inputSchema: { ...policy, ...selectQuerySchema.shape, nextLink }, annotations,
  }, ({ policyId, nextLink, ...query }) => result(() => graph.listPolicyServiceSettings(actor, policyId, query, nextLink)));
  server.registerTool("get_policy_service_setting", {
    description: "Read one policy service setting by its exact case-sensitive service ID.",
    inputSchema: { ...policy, serviceId: resourceId, ...selectQuerySchema.shape }, annotations,
  }, ({ policyId, serviceId, ...query }) => result(() => graph.getPolicyServiceSetting(actor, policyId, serviceId, query)));
  server.registerTool("get_policy_alert_settings", {
    description: "Read a policy's notify-only alert configuration. Missing configuration remains a 404, not an empty success.",
    inputSchema: { ...policy, ...selectQuerySchema.shape }, annotations,
  }, ({ policyId, ...query }) => result(() => graph.getPolicyAlertSettings(actor, policyId, query)));
  server.registerTool("list_policy_alert_recipients", {
    description: "Read alert recipients as users or reference links. No initial OData query options are supported.",
    inputSchema: { ...policy, references: z.boolean().optional(), nextLink }, annotations,
  }, ({ policyId, references = false, nextLink }) =>
    result(() => graph.listPolicyAlertRecipients(actor, policyId, references, nextLink)));
  server.registerTool("get_user_balance", {
    description: "Read one authorized user's balance; optionally expand serviceBalances. Preserve partial diagnostics, unevaluatedServices, decision reasons and data timestamps. There is no parent userBalances list.",
    inputSchema: { userId, ...userBalanceQuerySchema.shape }, annotations,
  }, ({ userId, ...query }) => result(() => graph.getUserBalance(actor, userId ?? actor.objectId, query)));
  server.registerTool("get_user_service_balance", {
    description: "Read a user's balance for one exact case-sensitive service ID. Missing or unevaluated quantities are not zero.",
    inputSchema: { userId, serviceId: resourceId, ...selectQuerySchema.shape }, annotations,
  }, ({ userId, serviceId, ...query }) =>
    result(() => graph.getUserServiceBalance(actor, userId ?? actor.objectId, serviceId, query)));
  server.registerTool("list_credit_requests", {
    description: "Read one page of credit requests, newest first (fixed order, no $orderby). Optional unqualified state 'pending' and serviceId filters, documented select, top 1-200 (default 50) and count (audit-only requests are excluded). Each item carries its strong @odata.etag for update_credit_request. Requires CopilotCostManagement-CreditReq.Read.All and an administrator or reader role. Follow nextLink unchanged; do not combine it with query options. 503 serviceNotAvailable is not an empty list.",
    inputSchema: { ...creditRequestQuerySchema.shape, nextLink }, annotations,
  }, ({ nextLink, ...query }) => result(() => graph.listCreditRequests(actor, query, nextLink)));
  server.registerTool("get_credit_request", {
    description: "Read one credit request by ID, including audit-only requests. Returns the current strong ETag in the etag field (ETag header) and @odata.etag; use it unchanged for update_credit_request or batch_record_credit_request_decisions. Requires CopilotCostManagement-CreditReq.Read.All.",
    inputSchema: { requestId: resourceId, select: creditRequestSelectSchema }, annotations,
  }, ({ requestId, ...query }) => result(() => graph.getCreditRequest(actor, requestId, query)));
}
