import { z } from "zod";

export const resourceId = z.string().min(1).max(256).refine(
  (id) => id !== "." && id !== ".." && !/[\u0000-\u001f\u007f/\\?#]/.test(id),
  "Use an exact resource identifier, not a path, name lookup, or URL.",
);
export const etagSchema = z.string().min(1).max(512).regex(/^(?:W\/)?"[^"\r\n]+"$/,
  "An exact parent-policy ETag is required; wildcard If-Match is not supported.");
export const strongEtagSchema = z.string().min(1).max(512).regex(/^"[^"\r\n]+"$/,
  "A strong quoted ETag from the latest read is required; weak (W/) and wildcard ETags are not supported.");
export const selectSchema = z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9]*(?:\/[A-Za-z][A-Za-z0-9]*){0,3}$/)).min(1).max(50).optional();
export const selectQuerySchema = z.object({ select: selectSchema }).strict();
const paging = {
  select: selectSchema,
  top: z.number().int().positive().max(2147483647).optional(),
  count: z.boolean().optional(),
};
const policyProperties = ["status", "displayName", "createdDateTime"];
const statuses = ["enabled", "disabled", "provisioning", "provisioningFailed", "unknownFutureValue"];

// Parse the documented comparison grammar instead of forwarding arbitrary OData expressions.
export function validFilter(text: string, policy: boolean): boolean {
  const tokens = text.match(/microsoft\.graph\.spendingPolicyStatus'(?:[^']|'')*'|'(?:[^']|'')*'|\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:Z|[+-]\d\d:\d\d)|[A-Za-z][A-Za-z0-9]*|[(),]|\S/g) ?? [];
  let i = 0;
  let depth = 0;
  const stringLiteral = (s: string) => /^'(?:[^']|'')*'$/.test(s);
  function comparison(): boolean {
    const left = tokens[i++];
    const op = tokens[i++];
    if (!left || !op) return false;
    if (!policy && op === "in" && left === "serviceId") {
      if (tokens[i++] !== "(" || !stringLiteral(tokens[i++] ?? "")) return false;
      while (tokens[i] === ",") {
        i++;
        if (!stringLiteral(tokens[i++] ?? "")) return false;
      }
      return tokens[i++] === ")";
    }
    const right = tokens[i++];
    if (!right || (op !== "eq" && (!policy || op !== "ne"))) return false;
    const properties = policy ? policyProperties : ["serviceId", "isConsumptionAllowed"];
    const property = properties.includes(left) ? left : properties.includes(right) ? right : undefined;
    const value = property === left ? right : left;
    if (!property || properties.includes(value)) return false;
    if (property === "status") {
      return statuses.some((status) => value === `microsoft.graph.spendingPolicyStatus'${status}'`);
    }
    if (property === "createdDateTime") {
      return /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
        Number.isFinite(Date.parse(value));
    }
    if (property === "isConsumptionAllowed") return value === "true" || value === "false";
    return stringLiteral(value) && (property !== "displayName" || value.slice(1, -1).replace(/''/g, "'").length <= 64);
  }
  function atom(): boolean {
    if (tokens[i] !== "(") return comparison();
    if (++depth > 32) return false;
    i++;
    if (!expression()) return false;
    depth--;
    return tokens[i++] === ")";
  }
  function expression(): boolean {
    if (!atom()) return false;
    while (tokens[i] === "and" || (policy && tokens[i] === "or")) {
      i++;
      if (!atom()) return false;
    }
    return true;
  }
  return text.length <= 4000 && expression() && i === tokens.length;
}

export const policyQuerySchema = z.object({
  ...paging,
  orderby: z.string().max(200).regex(/^(?:displayName|createdDateTime)(?: (?:asc|desc))?(?:,\s*(?:displayName|createdDateTime)(?: (?:asc|desc))?)*$/).optional(),
  filter: z.string().refine((value) => validFilter(value, true), "Unsupported policy filter.").optional(),
}).strict();
export const serviceBalanceQuerySchema = z.object({
  ...paging,
  orderby: z.string().regex(/^serviceId(?: (?:asc|desc))?$/).optional(),
  filter: z.string().refine((value) => validFilter(value, false), "Unsupported service-balance filter.").optional(),
}).strict();
export const userBalanceQuerySchema = selectQuerySchema.extend({
  expand: z.literal("serviceBalances").optional(),
});
export type SelectQuery = z.infer<typeof selectQuerySchema>;
export type PolicyQuery = z.infer<typeof policyQuerySchema>;
export type ServiceBalanceQuery = z.infer<typeof serviceBalanceQuerySchema>;
export type UserBalanceQuery = z.infer<typeof userBalanceQuerySchema>;

export function queryUrl(base: string, query: SelectQuery | PolicyQuery | ServiceBalanceQuery | UserBalanceQuery): string {
  const url = new URL(base);
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) url.searchParams.set(`$${key}`, Array.isArray(value) ? value.join(",") : String(value));
  }
  return url.toString();
}

export const quantitySchema = z.discriminatedUnion("@odata.type", [
  z.object({
    "@odata.type": z.literal("#microsoft.graph.limitedCostManagementQuantity"),
    value: z.number().finite().nonnegative(),
    unit: z.literal("copilotCredit"),
  }).strict(),
  z.object({
    "@odata.type": z.literal("#microsoft.graph.unlimitedCostManagementQuantity"),
    unit: z.literal("copilotCredit"),
  }).strict(),
]);
const billingMethods = z.string().refine((value) => {
  const flags = value.split(",");
  return flags.length > 0 && new Set(flags).size === flags.length &&
    flags.every((flag) => ["notSpecified", "prepaidCredits", "payAsYouGo", "unknownFutureValue"].includes(flag));
}, "Use documented billingMethods flags, comma-separated.");
export const serviceSettingSchema = z.object({
  serviceId: resourceId,
  state: z.enum(["enabled", "disabled"]),
}).strict();
const policyFields = {
  displayName: z.string().min(10).max(64).regex(/^[\p{L}\p{N} ]+$/u),
  periodLimit: quantitySchema,
  perUserLimit: quantitySchema,
  billingMethods: billingMethods.optional(),
};
// All three coordinates are required and never null; computed billingResourceId/provisioningStatus are rejected.
export const billingInstrumentSchema = z.object({
  billingSubscriptionId: z.string().uuid(),
  billingResourceGroup: z.string().regex(/^[\p{L}\p{N}_().-]{1,90}$/u),
  billingRegion: z.string().regex(/^[A-Za-z][A-Za-z0-9]{1,63}$/),
}).strict();
const groupReference = z.object({
  "@odata.id": z.string().regex(/^https:\/\/graph\.microsoft\.com\/beta\/groups\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i),
}).strict();
export function includesPayAsYouGo(value: string | undefined): boolean {
  return value?.split(",").includes("payAsYouGo") === true;
}
export const policyCreateSchema = z.object({
  "@odata.type": z.enum(["#microsoft.graph.allUsersSpendingPolicy", "#microsoft.graph.selectedGroupsSpendingPolicy"]),
  ...policyFields,
  billingInstrument: billingInstrumentSchema.optional(),
  assignedGroups: z.array(groupReference).min(1).max(100).optional(),
  serviceSettings: z.array(serviceSettingSchema).min(1).max(100)
    .refine((items) => items.some((item) => item.state === "enabled"), "At least one service must be enabled.")
    .refine((items) => new Set(items.map((item) => item.serviceId)).size === items.length, "Duplicate service IDs."),
}).strict()
  .refine((body) => body.assignedGroups === undefined || body["@odata.type"] === "#microsoft.graph.selectedGroupsSpendingPolicy",
    "Inline assignedGroups are only valid for selectedGroupsSpendingPolicy.")
  .refine((body) => body.assignedGroups === undefined ||
    new Set(body.assignedGroups.map((group) => group["@odata.id"].toLowerCase())).size === body.assignedGroups.length,
  "Duplicate assigned groups.");
export const policyUpdateSchema = z.object({ ...policyFields, billingInstrument: billingInstrumentSchema }).partial().strict()
  .refine((body) => Object.keys(body).length > 0, "Supply at least one writable property.")
  .refine((body) => body.billingInstrument === undefined || includesPayAsYouGo(body.billingMethods),
    "billingInstrument is only accepted together with billingMethods that include payAsYouGo; instrument-only updates are not defined.");
export const alertUpdateSchema = z.object({
  isEnabled: z.boolean().optional(),
  thresholds: z.array(z.discriminatedUnion("@odata.type", [
    z.object({
      "@odata.type": z.literal("#microsoft.graph.percentageCostManagementAlertThreshold"),
      value: z.number().int().min(1).max(100),
    }).strict(),
    z.object({
      "@odata.type": z.literal("#microsoft.graph.absoluteCostManagementAlertThreshold"),
      value: z.number().finite().positive(),
      unit: z.literal("copilotCredit"),
    }).strict(),
  ])).max(100).optional(),
}).strict().refine((body) => Object.keys(body).length > 0, "Supply isEnabled or thresholds.");

export const creditRequestSelectSchema = z.array(z.enum([
  "id", "state", "requestType", "requestedBy", "decisionBy", "createdDateTime", "lastModifiedDateTime",
  "expirationDateTime", "serviceId",
])).min(1).max(9).optional();
const creditDecision = { requestId: resourceId, etag: strongEtagSchema, state: z.enum(["approved", "rejected"]) };
export const creditDecisionItemSchema = z.object(creditDecision).strict();
export const creditBatchSchema = z.object({
  requests: z.array(creditDecisionItemSchema).min(1).max(100)
    .refine((items) => new Set(items.map((item) => item.requestId)).size === items.length,
      "requestId values must be unique within one batch."),
}).strict();

export const creditRequestQuerySchema = z.object({
  top: z.number().int().min(1).max(200).optional(),
  state: z.literal("pending").optional().describe("Only the unqualified literal 'pending' is supported."),
  serviceId: z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/).optional(),
  select: creditRequestSelectSchema,
  count: z.boolean().optional(),
}).strict();
export type CreditRequestQuery = z.infer<typeof creditRequestQuerySchema>;

const existing = { policyId: resourceId, etag: etagSchema };
export const writeSchemas = {
  create_spending_policy: z.object({ body: policyCreateSchema }).strict(),
  update_spending_policy: z.object({ ...existing, body: policyUpdateSchema }).strict(),
  delete_spending_policy: z.object(existing).strict(),
  add_policy_assigned_group: z.object({ ...existing, groupId: z.string().uuid() }).strict(),
  remove_policy_assigned_group: z.object({ ...existing, groupId: z.string().uuid() }).strict(),
  create_policy_service_setting: z.object({ ...existing, body: serviceSettingSchema }).strict(),
  update_policy_service_setting: z.object({
    ...existing, serviceId: resourceId, body: z.object({ state: z.enum(["enabled", "disabled"]) }).strict(),
  }).strict(),
  update_policy_alert_settings: z.object({ ...existing, body: alertUpdateSchema }).strict(),
  delete_policy_alert_settings: z.object(existing).strict(),
  add_policy_alert_recipient: z.object({ ...existing, userId: z.string().uuid() }).strict(),
  remove_policy_alert_recipient: z.object({ ...existing, userId: z.string().uuid() }).strict(),
  update_credit_request: z.object(creditDecision).strict(),
  batch_record_credit_request_decisions: creditBatchSchema,
} as const;
export type WriteOperation = keyof typeof writeSchemas;
export type WriteParameters<O extends WriteOperation> = z.infer<(typeof writeSchemas)[O]>;
export const writeOperationSchema = z.enum(Object.keys(writeSchemas) as [WriteOperation, ...WriteOperation[]]);
