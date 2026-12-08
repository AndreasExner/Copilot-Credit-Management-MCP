import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Actor } from "../auth/validate-token.js";
import type { GraphClient, GraphResult } from "../graph/client.js";
import { safeError } from "../errors.js";
import {
  dateSchema, dimensionSchema, expandSchema, fundingRequest, monthSchema, orderbySchema, timestampSchema,
  usageListRequest, usageRecordRequest, usageSelect, userDetailRequest, userServicesRequest, userSessionsRequest,
  type Clock,
} from "../graph/usage.js";

const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const nextLink = z.string().max(16000).optional()
  .describe("The unchanged @odata.nextLink from the preceding page; omit for the first page and do not combine it with other query options.");
const select = usageSelect.describe("Documented property names; nested paths use '/', for example dataStatus/latestSourceDateTime.");
const userId = z.string().uuid().optional().describe("Entra user object GUID. Omit for the signed-in caller.");
const timeWindow = {
  startDateTime: timestampSchema.describe("Inclusive UTC start, ISO 8601 ending in Z, up to seven fractional digits."),
  endDateTime: timestampSchema.describe("Exclusive UTC end, not later than now; at most 24 hours after the start and not across a UTC month boundary (00:00:00Z on the first of the next month is allowed)."),
};
const usageNote = "Missing rows, 404 usageDataUnavailable and 503 sourceUnavailable are never zero consumption. Preserve dataStatus/latestSourceDateTime; it does not prove completeness.";

export interface UsageReportOptions {
  detailReads: boolean;
  now?: Clock;
}

async function run(read: () => Promise<GraphResult>, context: Record<string, unknown>) {
  try {
    const output = { ...(await read()), report: context };
    return { content: [{ type: "text" as const, text: JSON.stringify(output) }], structuredContent: output };
  } catch (error) {
    return { isError: true, content: [{ type: "text" as const, text: JSON.stringify(safeError(error).toJSON()) }] };
  }
}

export function registerUsageReports(server: McpServer, actor: Actor, graph: GraphClient, options: UsageReportOptions) {
  const now = options.now ?? Date.now;
  server.registerTool("list_usage_records", {
    description: `Read one page of daily Copilot Credit usage records for one completed UTC day (endDate = startDate + 1 day, its midnight not later than now), by dimension user, group or service. Ranked by consumedQuantity; optional id filters one user/group/service. user/group need CopilotCostManagement-UserData.Read.All, service needs CopilotCostManagement-Reports.Read.All. Follow nextLink unchanged; pages are not a point-in-time snapshot. ${usageNote}`,
    inputSchema: {
      dimension: dimensionSchema,
      startDate: dateSchema.optional().describe("Inclusive UTC day, YYYY-MM-DD. Required without nextLink."),
      endDate: dateSchema.optional().describe("Exclusive end, startDate plus one day. Required without nextLink."),
      top: z.number().int().min(1).max(100).optional(),
      orderby: orderbySchema.optional(),
      id: z.string().min(1).max(256).optional().describe("Exact userId/groupId GUID or serviceId to filter (eq)."),
      count: z.boolean().optional(),
      select,
      nextLink,
    },
    annotations,
  }, (input) => run(async () => {
    const request = usageListRequest(input, now());
    return graph.get(actor, request.url, request.scope);
  }, { dimension: input.dimension, startDate: input.startDate, endDate: input.endDate }));

  server.registerTool("get_usage_record", {
    description: `Read one user, group or service usage record for one completed UTC day. 404 usageDataUnavailable is not proof of zero consumption. ${usageNote}`,
    inputSchema: {
      dimension: dimensionSchema,
      id: z.string().min(1).max(256).describe("Exact userId/groupId GUID or serviceId."),
      startDate: dateSchema, endDate: dateSchema, select,
    },
    annotations,
  }, (input) => run(async () => {
    const request = usageRecordRequest(input, now());
    return graph.get(actor, request.url, request.scope);
  }, { dimension: input.dimension, id: input.id, startDate: input.startDate, endDate: input.endDate }));

  server.registerTool("list_funding_usage_records", {
    description: `Read the tenant's Copilot Credit consumption for one UTC calendar month split by funding class (not paged; no currency or invoice amounts). Requires CopilotCostManagement-Reports.Read.All. ${usageNote}`,
    inputSchema: { month: monthSchema, orderby: orderbySchema.optional(), count: z.boolean().optional(), select },
    annotations,
  }, (input) => run(async () => {
    const request = fundingRequest(input);
    return graph.get(actor, request.url, request.scope);
  }, { month: input.month }));

  if (!options.detailReads) return;

  server.registerTool("get_user_usage_detail", {
    description: `Read one user's raw usage over a UTC timestamp window of at most 24 hours (no UTC month crossing), optionally expanding services and/or sessions. Omit userId for the caller. Requires CopilotCostManagement-UserData.Read.All and ENABLE_USAGE_DETAIL_READS. dataStatus can be null; null is not an error or the current time. Expanded sessions may carry sessions@odata.nextLink; use list_user_usage_sessions for complete paging. ${usageNote}`,
    inputSchema: { userId, ...timeWindow, expand: expandSchema.optional(), select },
    annotations,
  }, (input) => run(async () => {
    const request = userDetailRequest({ ...input, userId: input.userId ?? actor.objectId }, now());
    return graph.get(actor, request.url, request.scope);
  }, { userId: input.userId ?? actor.objectId, startDateTime: input.startDateTime, endDateTime: input.endDateTime }));

  server.registerTool("list_user_usage_services", {
    description: `Read one user's raw usage split by governed service for the same kind of UTC window (not paged; rows need not sum exactly to the parent). Omit userId for the caller. Requires CopilotCostManagement-UserData.Read.All and ENABLE_USAGE_DETAIL_READS. ${usageNote}`,
    inputSchema: { userId, ...timeWindow, select },
    annotations,
  }, (input) => run(async () => {
    const request = userServicesRequest({ ...input, userId: input.userId ?? actor.objectId }, now());
    return graph.get(actor, request.url, request.scope);
  }, { userId: input.userId ?? actor.objectId, startDateTime: input.startDateTime, endDateTime: input.endDateTime }));

  server.registerTool("list_user_usage_sessions", {
    description: `Read one page of a user's raw usage grouped by session for a UTC window (default page 20, maximum 100). Activity without a session identifier may be omitted, so rows need not sum to the parent. Omit userId for the caller; keep the same userId while paging. Requires CopilotCostManagement-UserData.Read.All and ENABLE_USAGE_DETAIL_READS. Follow nextLink unchanged. ${usageNote}`,
    inputSchema: {
      userId,
      startDateTime: timeWindow.startDateTime.optional(), endDateTime: timeWindow.endDateTime.optional(),
      top: z.number().int().min(1).max(100).optional(), select, nextLink,
    },
    annotations,
  }, (input) => run(async () => {
    const request = userSessionsRequest({ ...input, userId: input.userId ?? actor.objectId }, now());
    return graph.get(actor, request.url, request.scope);
  }, { userId: input.userId ?? actor.objectId, startDateTime: input.startDateTime, endDateTime: input.endDateTime }));
}
