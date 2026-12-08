import { createHash, randomBytes } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Actor } from "../auth/validate-token.js";
import type { GraphClient } from "../graph/client.js";
import { includesPayAsYouGo, writeOperationSchema, writeSchemas, type WriteOperation, type WriteParameters } from "../graph/contracts.js";
import { safeError, ServiceError } from "../errors.js";

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function caller(actor: Actor): string {
  return JSON.stringify([actor.tenantId, actor.objectId, actor.clientId]);
}

function digest(operation: WriteOperation, parameters: unknown): string {
  return createHash("sha256").update(canonical({ operation, parameters })).digest("hex");
}

export class WriteConfirmations {
  private readonly tokens = new Map<string, { caller: string; digest: string; expiresAt: number }>();

  constructor(private readonly now: () => number = Date.now, private readonly lifetimeMs = 5 * 60 * 1000) {}

  prepare(actor: Actor, operation: WriteOperation, parameters: unknown) {
    const parsed = writeSchemas[operation].parse(parameters);
    for (const [token, entry] of this.tokens) {
      if (entry.expiresAt <= this.now()) this.tokens.delete(token);
    }
    if (this.tokens.size >= 10000 || [...this.tokens.values()].filter((entry) => entry.caller === caller(actor)).length >= 50) {
      throw new ServiceError("confirmation_capacity", "Too many pending confirmations. Wait for expiry.", 429);
    }
    const token = randomBytes(32).toString("base64url");
    const expiresAt = this.now() + this.lifetimeMs;
    this.tokens.set(token, { caller: caller(actor), digest: digest(operation, parsed), expiresAt });
    return { operation, parameters: parsed, confirmationToken: token, expiresAt: new Date(expiresAt).toISOString() };
  }

  consume(actor: Actor, operation: WriteOperation, parameters: unknown, token: string, confirmed: boolean) {
    const entry = this.tokens.get(token);
    if (!confirmed || !entry || entry.expiresAt <= this.now() || entry.caller !== caller(actor) ||
      entry.digest !== digest(operation, parameters)) {
      throw new ServiceError("invalid_confirmation",
        "Explicit confirmation and an unexpired token for this exact caller, operation, payload and ETag are required.", 403);
    }
    // Consume synchronously before awaiting Graph so concurrent replay cannot dispatch a second mutation.
    this.tokens.delete(token);
  }
}

const consequences: Record<WriteOperation, string> = {
  create_spending_policy: "Creates a disabled policy. Billing Administrator or Global Administrator is required. Link groups separately for selected-groups policies (or inline assignedGroups, which also needs the Assignment write scope); observe provisioning.",
  update_spending_policy: "Changes limits or billing methods. Zero is a finite zero-credit cap, not unlimited. Audience and status cannot be changed. billingInstrument is accepted only when billingMethods changes from non-pay-as-you-go to include payAsYouGo.",
  delete_spending_policy: "Deletes the spending policy and its accounting context; recreating it creates a new ID and resets consumption accounting.",
  add_policy_assigned_group: "Links an existing group to this selected-groups policy only; does not change directory group membership.",
  remove_policy_assigned_group: "Removes only this policy-group reference. The last assigned group cannot be removed.",
  create_policy_service_setting: "Adds one service category to this policy.",
  update_policy_service_setting: "Enables or disables one service. At least one service must remain enabled; no service DELETE exists.",
  update_policy_alert_settings: "Changes notification settings only, not credit limits. Omitted fields are retained; [] clears thresholds. Enabling requires recipients.",
  delete_policy_alert_settings: "Removes alert configuration and turns notifications off, but retains recipient references.",
  add_policy_alert_recipient: "Adds a tenant user reference as an alert recipient; does not change user data or credit limits.",
  remove_policy_alert_recipient: "Removes only the recipient reference, never the user. The last recipient cannot be removed while alerting is enabled.",
  update_credit_request: "Records one decision on a credit request (pending to approved or rejected only). An approval does not by itself grant credits; the service manages any allocation. The decision resets the request's expiration to 90 days and cannot be reverted through this API.",
  batch_record_credit_request_decisions: "Records up to 100 independent credit-request decisions in one call. NOT atomic: some items can succeed while others fail, and every item status is returned. An approval does not by itself grant credits. No automatic retry; after a partial result list the requests again for fresh ETags and send only the decisions still wanted.",
};

function previewWarnings(operation: WriteOperation, parameters: unknown): string[] {
  const warnings: string[] = [];
  const body = (parameters && typeof parameters === "object" && "body" in parameters ? parameters.body : undefined) as
    Record<string, unknown> | undefined;
  if (operation === "create_spending_policy" && body) {
    const payg = includesPayAsYouGo(typeof body.billingMethods === "string" ? body.billingMethods : undefined);
    if (body.billingInstrument !== undefined && !payg) {
      warnings.push("billingInstrument is applied only when billingMethods includes payAsYouGo; otherwise the coordinates are ignored.");
    }
    if (payg && body.billingInstrument === undefined) {
      warnings.push("payAsYouGo without billingInstrument supplies no explicit Azure billing target.");
    }
    if (body.billingInstrument !== undefined) {
      warnings.push("Preview feature: billingInstrument provisioning is asynchronous; read billingInstrument/provisioningStatus afterwards. Status and provisioning are separate lifecycles.");
    }
    if (Array.isArray(body.assignedGroups)) {
      warnings.push("Inline assignedGroups need both CopilotCostManagement-Policy.ReadWrite.All and CopilotCostManagement-Assignment.ReadWrite.All. Learn does not document the inline body format; if Graph rejects it, create without assignedGroups and use add_policy_assigned_group.");
    }
  }
  if (operation === "update_spending_policy" && body?.billingInstrument !== undefined) {
    warnings.push("Preview feature: billingInstrument is only valid when stored funding changes from non-pay-as-you-go to include payAsYouGo; Graph does not support replacing an existing instrument. Read billingInstrument/provisioningStatus afterwards.");
  }
  return warnings;
}

const batchResponseSchema = z.object({
  succeededCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  responses: z.array(z.object({ requestId: z.string(), status: z.string() }).passthrough()),
}).passthrough();

// A 200 batch response can still contain failed items, so each outcome is surfaced explicitly.
function batchOutcome(requested: unknown, data: unknown) {
  const parsed = batchResponseSchema.safeParse(data);
  if (!parsed.success) {
    return { status: "unrecognized_response", message: "Graph returned an unexpected batch response; read every credit request again before another decision." };
  }
  const requestedIds = Array.isArray(requested) ? requested.map((item: { requestId: string }) => item.requestId) : [];
  const reported = new Set(parsed.data.responses.map((item) => item.requestId));
  const unreportedRequestIds = requestedIds.filter((id) => !reported.has(id));
  const allSucceeded = parsed.data.failedCount === 0 && unreportedRequestIds.length === 0 &&
    parsed.data.responses.length === requestedIds.length && parsed.data.responses.every((item) => item.status === "succeeded");
  return {
    status: allSucceeded ? "all_succeeded" : "partial_or_failed",
    succeededCount: parsed.data.succeededCount,
    failedCount: parsed.data.failedCount,
    items: parsed.data.responses,
    unreportedRequestIds,
    retry: "none",
    ...(allSucceeded ? {} : {
      nextStep: "Not atomic: succeeded items stay applied. List the affected credit requests again for current ETags and prepare a new batch with only the decisions still wanted.",
    }),
  };
}

export interface WriteOptions {
  enabled: boolean;
  confirmations: WriteConfirmations;
}

export function registerCostManagementWrites(server: McpServer, actor: Actor, graph: GraphClient, options: WriteOptions) {
  if (!options.enabled) return;
  const authorize = () => {
    if (!options.enabled || !actor.scopes.has("Mcp.Read")) {
      throw new ServiceError("writes_disabled", "Writes require server opt-in and authenticated delegated MCP access.", 403);
    }
  };
  server.registerTool("prepare_cost_management_write", {
    description: "Prepare, but DO NOT execute, one explicit cost-management mutation. Show the returned operation, parameters and consequences to the user and obtain explicit approval. Then call that operation with the identical parameters, confirmationToken and confirmed:true. Tokens expire after five minutes and are single-use, bound to caller, action, payload and parent ETag. Preparation alone is not confirmation.",
    inputSchema: {
      operation: writeOperationSchema,
      parameters: z.record(z.unknown()).describe("Exact parameters of the named write tool, without confirmationToken or confirmed."),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async ({ operation, parameters }) => {
    try {
      authorize();
      const preview = { ...options.confirmations.prepare(actor, operation, parameters),
        consequences: consequences[operation], requiresExplicitConfirmation: true };
      const warnings = previewWarnings(operation, preview.parameters);
      const output = warnings.length ? { ...preview, warnings } : preview;
      return { content: [{ type: "text", text: JSON.stringify(output) }], structuredContent: output };
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: JSON.stringify(safeError(error).toJSON()) }] };
    }
  });
  const creditOperations: WriteOperation[] = ["update_credit_request", "batch_record_credit_request_decisions"];
  for (const operation of Object.keys(writeSchemas) as WriteOperation[]) {
    const schema = writeSchemas[operation];
    const credit = creditOperations.includes(operation);
    server.registerTool(operation, {
      description: `${consequences[operation]} Requires ENABLE_COST_MANAGEMENT_WRITES=true, delegated Graph write consent, and explicit user approval of a prepared operation. Supply the exact preview parameters and single-use confirmation token. ${credit
        ? "Credit-request decisions use the strong quoted ETag from get_credit_request or list_credit_requests (@odata.etag); weak W/ and * are rejected; on 412 read fresh state and prepare/confirm again."
        : "All existing-resource operations use the parent-policy ETag in If-Match; on 412 read fresh state and prepare/confirm again."} No automatic write retries.`,
      inputSchema: {
        ...schema.shape,
        confirmationToken: z.string().min(40).max(100),
        confirmed: z.literal(true).describe("Set true only after the user explicitly approves the prepared preview."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: credit || (operation !== "create_spending_policy" && operation !== "create_policy_service_setting" &&
          operation !== "add_policy_assigned_group" && operation !== "add_policy_alert_recipient"),
        idempotentHint: false,
        openWorldHint: true,
      },
    }, async (input: Record<string, unknown>) => {
      try {
        authorize();
        const { confirmationToken, confirmed, ...parameters } = input;
        const parsed = schema.parse(parameters);
        options.confirmations.consume(actor, operation, parsed, z.string().parse(confirmationToken), confirmed === true);
        const result = await graph.write(actor, operation, parsed as WriteParameters<typeof operation>);
        const output = operation === "batch_record_credit_request_decisions"
          ? { ...result, batchOutcome: batchOutcome((parsed as { requests?: unknown }).requests, result.data) }
          : { ...result };
        return { content: [{ type: "text" as const, text: JSON.stringify(output) }], structuredContent: output };
      } catch (error) {
        return { isError: true, content: [{ type: "text" as const, text: JSON.stringify(safeError(error).toJSON()) }] };
      }
    });
  }
}
