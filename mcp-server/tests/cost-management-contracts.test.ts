import { describe, expect, it, vi } from "vitest";
import { GraphClient, graphBaseUrl, policyAssignedGroupsPageUrl, policyPageUrl, userServiceBalancePageUrl } from "../src/graph/client.js";
import {
  alertUpdateSchema, policyCreateSchema, policyQuerySchema, policyUpdateSchema, quantitySchema,
  selectQuerySchema, serviceBalanceQuerySchema, writeSchemas, type WriteOperation, type WriteParameters,
} from "../src/graph/contracts.js";
import { loadConfig } from "../src/config.js";
import { WriteConfirmations } from "../src/tools/writes.js";
import { actor, config } from "./helpers.js";

export const policyBody = {
  "@odata.type": "#microsoft.graph.selectedGroupsSpendingPolicy",
  displayName: "Pilot monthly limit",
  periodLimit: { "@odata.type": "#microsoft.graph.limitedCostManagementQuantity", value: 0, unit: "copilotCredit" },
  perUserLimit: { "@odata.type": "#microsoft.graph.unlimitedCostManagementQuantity", unit: "copilotCredit" },
  serviceSettings: [{ serviceId: "workIQ", state: "enabled" }],
};
const existing = { policyId: "policy:returned value", etag: 'W/"1"' };
const parent = `${graphBaseUrl}/spendingPolicies/policy%3Areturned%20value`;
const groups = "/microsoft.graph.selectedGroupsSpendingPolicy/assignedGroups";
const refBody = (kind: string) => ({ "@odata.id": `https://graph.microsoft.com/beta/${kind}/${actor.objectId}` });
export const cases: {
  operation: WriteOperation; parameters: WriteParameters<WriteOperation>; method: string; suffix: string; body?: unknown;
}[] = [
  { operation: "create_spending_policy", parameters: { body: policyCreateSchema.parse(policyBody) },
    method: "POST", suffix: "", body: policyBody },
  { operation: "update_spending_policy", parameters: { ...existing, body: { displayName: "Changed monthly limit" } },
    method: "PATCH", suffix: "", body: { displayName: "Changed monthly limit" } },
  { operation: "delete_spending_policy", parameters: existing, method: "DELETE", suffix: "" },
  { operation: "add_policy_assigned_group", parameters: { ...existing, groupId: actor.objectId },
    method: "POST", suffix: `${groups}/$ref`, body: refBody("groups") },
  { operation: "remove_policy_assigned_group", parameters: { ...existing, groupId: actor.objectId },
    method: "DELETE", suffix: `${groups}/${actor.objectId}/$ref` },
  { operation: "create_policy_service_setting", parameters: { ...existing, body: { serviceId: "workIQ", state: "enabled" } },
    method: "POST", suffix: "/serviceSettings", body: { serviceId: "workIQ", state: "enabled" } },
  { operation: "update_policy_service_setting", parameters: { ...existing, serviceId: "workIQ", body: { state: "disabled" } },
    method: "PATCH", suffix: "/serviceSettings/workIQ", body: { state: "disabled" } },
  { operation: "update_policy_alert_settings", parameters: { ...existing, body: { thresholds: [] } },
    method: "PATCH", suffix: "/emailThresholdSettings", body: { thresholds: [] } },
  { operation: "delete_policy_alert_settings", parameters: existing, method: "DELETE", suffix: "/emailThresholdSettings" },
  { operation: "add_policy_alert_recipient", parameters: { ...existing, userId: actor.objectId },
    method: "POST", suffix: "/emailThresholdSettings/recipients/$ref", body: refBody("users") },
  { operation: "remove_policy_alert_recipient", parameters: { ...existing, userId: actor.objectId },
    method: "DELETE", suffix: `/emailThresholdSettings/recipients/${actor.objectId}/$ref` },
];

describe("cost management write contracts", () => {
  it.each(cases)("$operation uses only the explicit documented method, path, payload, ETag and scope", async (test) => {
    const status = test.operation.startsWith("create_") ? 201 : test.method === "PATCH" ? 200 : 204;
    const fetcher = vi.fn<typeof fetch>(async () => status === 204
      ? new Response(null, { status, headers: { etag: 'W/"2"' } })
      : Response.json({ id: "returned" }, { status, headers: { etag: 'W/"2"' } }));
    const getToken = vi.fn(async () => "token");
    const graph = new GraphClient({ ...config, enableCostManagementWrites: true }, getToken, fetcher);
    const result = await graph.write(actor, test.operation, test.parameters);
    expect(result.etag).toBe('W/"2"');
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, options] = fetcher.mock.calls[0]!;
    expect(url).toBe((test.operation === "create_spending_policy" ? `${graphBaseUrl}/spendingPolicies` : parent) + test.suffix);
    expect(options).toMatchObject({ method: test.method, redirect: "error" });
    const headers = options?.headers as Record<string, string>;
    expect(headers["If-Match"]).toBe(test.operation === "create_spending_policy" ? undefined : existing.etag);
    expect(headers["content-type"]).toBe(test.body === undefined ? undefined : "application/json");
    expect(options?.body === undefined ? undefined : JSON.parse(String(options.body))).toEqual(test.body);
    const scope = test.operation.includes("assigned_group") ? "Assignment" : "Policy";
    expect(getToken).toHaveBeenCalledWith(actor,
      [`https://graph.microsoft.com/CopilotCostManagement-${scope}.ReadWrite.All`], expect.any(AbortSignal));
  });
  it("requires write opt-in even when the adapter is called directly", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const graph = new GraphClient(config, async () => "token", fetcher);
    await expect(graph.write(actor, "delete_spending_policy", existing)).rejects.toMatchObject({ code: "writes_disabled" });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each([400, 403, 404, 409, 412, 429, 503])("preserves HTTP %i and nested diagnostics, never retries writes", async (status) => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({
      error: { code: status === 412 ? "PreconditionFailed" : "GraphFailure", message: "private content",
        innerError: { "request-id": "inner-id", date: "2026-10-21T05:00:00Z", innerError: { code: "Detail" } } },
    }, { status, headers: { "request-id": "outer-id" } }));
    const graph = new GraphClient({ ...config, enableCostManagementWrites: true }, async () => "token", fetcher);
    await expect(graph.write(actor, "delete_spending_policy", existing)).rejects.toMatchObject({
      status, upstreamRequestId: "outer-id", innerError: { "request-id": "inner-id", innerError: { code: "Detail" } },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("refreshes a missing ETag without repeating an applied mutation", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json({ "@odata.etag": 'W/"3"' }));
    const graph = new GraphClient({ ...config, enableCostManagementWrites: true }, async () => "token", fetcher);
    expect((await graph.write(actor, "update_policy_alert_settings", { ...existing, body: { isEnabled: false } })).etag).toBe('W/"3"');
    expect(fetcher.mock.calls.map((call) => call[1]?.method)).toEqual(["PATCH", "GET"]);
  });
  it("reports ETag-refresh failure as post-write diagnostics, not an ambiguous mutation failure", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json({ error: { code: "Forbidden" } }, { status: 403 }));
    const graph = new GraphClient({ ...config, enableCostManagementWrites: true }, async () => "token", fetcher);
    expect(await graph.write(actor, "update_policy_alert_settings", { ...existing, body: { isEnabled: false } }))
      .toMatchObject({ data: null, etagRefreshError: { code: "Forbidden", status: 403 } });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("does not retry an ambiguous mutation transport failure", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => { throw new Error("response lost"); });
    const graph = new GraphClient({ ...config, enableCostManagementWrites: true }, async () => "token", fetcher);
    await expect(graph.write(actor, "delete_spending_policy", existing)).rejects.toMatchObject({
      code: "graph_network_error", message: expect.stringContaining("outcome may be unknown"),
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["remove_policy_assigned_group", { ...existing, groupId: actor.objectId }, "last group"],
    ["update_policy_service_setting", { ...existing, serviceId: "workIQ", body: { state: "disabled" } }, "last enabled service"],
    ["remove_policy_alert_recipient", { ...existing, userId: actor.objectId }, "last active recipient"],
    ["update_spending_policy", { ...existing, body: { displayName: "Changed monthly limit" } }, "provisioning policy"],
  ] as const)("preserves Graph business-rule refusal of %s (%s)", async (operation, parameters, _reason) => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ error: { code: "invalidRequest" } }, { status: 400 }));
    const graph = new GraphClient({ ...config, enableCostManagementWrites: true }, async () => "token", fetcher);
    await expect(graph.write(actor, operation, parameters)).rejects.toMatchObject({ code: "invalidRequest", status: 400 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("strict write value contracts", () => {
  it("distinguishes a zero limit from unlimited and supports combined billing flags", () => {
    expect(policyCreateSchema.parse({ ...policyBody, billingMethods: "prepaidCredits,payAsYouGo" }).periodLimit)
      .toMatchObject({ value: 0 });
    expect(quantitySchema.parse(policyBody.perUserLimit)).not.toHaveProperty("value");
  });
  it.each([
    { ...policyBody, status: "enabled" }, { ...policyBody, createdDateTime: "2026-01-01" },
    { ...policyBody, displayName: "short" }, { ...policyBody, displayName: "Invalid-name" },
    { ...policyBody, displayName: "a".repeat(65) }, { ...policyBody, emailThresholdSettings: {} },
    { ...policyBody, assignedGroups: [{ id: actor.objectId }] },
    { ...policyBody, serviceSettings: [{ serviceId: "workIQ", state: "disabled" }] },
    { ...policyBody, serviceSettings: [{ serviceId: "workIQ", state: "enabled" }, { serviceId: "workIQ", state: "disabled" }] },
    { ...policyBody, perUserLimit: null }, { ...policyBody, billingMethods: "invalid" },
    { ...policyBody, periodLimit: { ...policyBody.periodLimit, value: -1 } },
    { ...policyBody, perUserLimit: { ...policyBody.perUserLimit, value: 0 } },
  ])("rejects unsupported create payload %#", (body) => expect(policyCreateSchema.safeParse(body).success).toBe(false));
  it.each([{ status: "enabled" }, { "@odata.type": "#microsoft.graph.allUsersSpendingPolicy" }, {}, { displayName: null }])(
    "rejects immutable/status/null/empty policy patches %#", (body) => expect(policyUpdateSchema.safeParse(body).success).toBe(false));
  it("preserves omitted versus empty alert fields and accepts valid threshold variants", () => {
    expect(alertUpdateSchema.parse({ thresholds: [] })).toEqual({ thresholds: [] });
    expect(alertUpdateSchema.parse({ isEnabled: false })).toEqual({ isEnabled: false });
    expect(alertUpdateSchema.parse({ thresholds: [
      { "@odata.type": "#microsoft.graph.percentageCostManagementAlertThreshold", value: 100 },
      { "@odata.type": "#microsoft.graph.absoluteCostManagementAlertThreshold", value: 0.5, unit: "copilotCredit" },
    ] }).thresholds).toHaveLength(2);
  });
  it.each([
    {}, { isEnabled: null }, { thresholds: null }, { thresholds: [null] },
    ...[0, 101, 1.5].map((value) => ({ thresholds: [{ "@odata.type": "#microsoft.graph.percentageCostManagementAlertThreshold", value }] })),
    { thresholds: [{ "@odata.type": "#microsoft.graph.absoluteCostManagementAlertThreshold", value: 0, unit: "copilotCredit" }] },
  ])("rejects invalid alert merge %#", (body) => expect(alertUpdateSchema.safeParse(body).success).toBe(false));
  it.each(["*", 'W/"1"\r\nother: bad', "", "not-an-etag"])("rejects unsafe ETag %s", (etag) => {
    expect(writeSchemas.delete_spending_policy.safeParse({ ...existing, etag }).success).toBe(false);
  });
});

describe("billing instrument and inline assigned groups", () => {
  const instrument = { billingSubscriptionId: "11111111-2222-3333-4444-555555555555", billingResourceGroup: "Finance", billingRegion: "UnitedStates" };
  const groupRef = (id = actor.objectId) => ({ "@odata.id": `https://graph.microsoft.com/beta/groups/${id}` });
  const payg = { billingMethods: "payAsYouGo", billingInstrument: instrument };
  const policyScope = "https://graph.microsoft.com/CopilotCostManagement-Policy.ReadWrite.All";
  const assignmentScope = "https://graph.microsoft.com/CopilotCostManagement-Assignment.ReadWrite.All";

  it("accepts a complete billingInstrument on create and update and forwards it verbatim", async () => {
    expect(policyCreateSchema.safeParse({ ...policyBody, ...payg }).success).toBe(true);
    expect(policyCreateSchema.safeParse({ ...policyBody, billingMethods: "prepaidCredits,payAsYouGo", billingInstrument: instrument }).success).toBe(true);
    expect(policyUpdateSchema.safeParse({ billingMethods: "prepaidCredits,payAsYouGo", billingInstrument: instrument }).success).toBe(true);
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ id: "p" }, { status: 201, headers: { etag: 'W/"1"' } }));
    const getToken = vi.fn(async () => "token");
    const graph = new GraphClient({ ...config, enableCostManagementWrites: true }, getToken, fetcher);
    await graph.write(actor, "create_spending_policy", { body: policyCreateSchema.parse({ ...policyBody, ...payg }) });
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body))).toMatchObject({ billingInstrument: instrument });
    expect(getToken).toHaveBeenCalledWith(actor, [policyScope], expect.any(AbortSignal));
  });
  it.each([
    { billingSubscriptionId: instrument.billingSubscriptionId },
    {}, null,
    { ...instrument, billingRegion: null }, { ...instrument, billingResourceGroup: "" },
    { ...instrument, billingSubscriptionId: "not-a-guid" },
    { ...instrument, billingResourceId: "/subscriptions/x" }, { ...instrument, provisioningStatus: "inProgress" },
  ])("rejects partial, null or computed billingInstrument %#", (billingInstrument) => {
    expect(policyCreateSchema.safeParse({ ...policyBody, ...payg, billingInstrument }).success).toBe(false);
    expect(policyUpdateSchema.safeParse({ ...payg, billingInstrument }).success).toBe(false);
  });
  it("rejects instrument-only updates and instruments without payAsYouGo on update", () => {
    expect(policyUpdateSchema.safeParse({ billingInstrument: instrument }).success).toBe(false);
    expect(policyUpdateSchema.safeParse({ billingMethods: "prepaidCredits", billingInstrument: instrument }).success).toBe(false);
    expect(policyUpdateSchema.safeParse({ displayName: "Changed monthly limit", billingInstrument: instrument }).success).toBe(false);
  });
  it("requests both write scopes only for a nonempty inline assignedGroups collection on selected-groups policies", async () => {
    const group = groupRef();
    expect(policyCreateSchema.safeParse({ ...policyBody, assignedGroups: [group] }).success).toBe(true);
    for (const assignedGroups of [[], [group, group], [{ id: actor.objectId }], [groupRef("not-a-guid")], null]) {
      expect(policyCreateSchema.safeParse({ ...policyBody, assignedGroups }).success).toBe(false);
    }
    expect(policyCreateSchema.safeParse({
      ...policyBody, "@odata.type": "#microsoft.graph.allUsersSpendingPolicy", assignedGroups: [group],
    }).success).toBe(false);
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ id: "p" }, { status: 201, headers: { etag: 'W/"1"' } }));
    const getToken = vi.fn(async () => "token");
    const graph = new GraphClient({ ...config, enableCostManagementWrites: true }, getToken, fetcher);
    await graph.write(actor, "create_spending_policy", { body: policyCreateSchema.parse({ ...policyBody, assignedGroups: [group] }) });
    expect(getToken).toHaveBeenLastCalledWith(actor, [policyScope, assignmentScope], expect.any(AbortSignal));
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body)).assignedGroups).toEqual([group]);
    await graph.write(actor, "create_spending_policy", { body: policyCreateSchema.parse(policyBody) });
    expect(getToken).toHaveBeenLastCalledWith(actor, [policyScope], expect.any(AbortSignal));
  });
  it("accepts nested select paths with bounded segments", () => {
    expect(selectQuerySchema.safeParse({ select: ["billingInstrument/provisioningStatus", "id"] }).success).toBe(true);
    expect(selectQuerySchema.safeParse({ select: ["billingInstrument//x"] }).success).toBe(false);
    expect(selectQuerySchema.safeParse({ select: ["a/b/c/d/e"] }).success).toBe(false);
  });
});

describe("documented query dialects", () => {
  it.each([
    "status eq microsoft.graph.spendingPolicyStatus'enabled'",
    "'Pilot O''Brien' ne displayName or createdDateTime eq 2026-07-27T09:15:00Z",
    "(displayName eq 'A and B') and (microsoft.graph.spendingPolicyStatus'disabled' ne status)",
    "2026-07-27T09:15:00+02:00 ne createdDateTime",
  ])("allows policy filter %s", (filter) => expect(policyQuerySchema.safeParse({ filter }).success).toBe(true));
  it.each([
    "status eq 'enabled'", "status eq microsoft.graph.spendingPolicyStatus'fake'", "displayName eq null",
    "displayName in ('test')", "contains(displayName,'test')", "not (displayName eq 'test')",
    "createdDateTime eq 2026-07-27T09:15:00.500Z", "displayName eq displayName", "displayName gt 'x'",
  ])("rejects unsupported policy filter %s", (filter) => expect(policyQuerySchema.safeParse({ filter }).success).toBe(false));
  it.each([
    "serviceId eq 'workIQ'", "'workIQ' eq serviceId and false eq isConsumptionAllowed",
    "serviceId in ('workIQ','cowork') and isConsumptionAllowed eq true",
    "serviceId eq 'workIQ' and serviceId eq 'cowork'",
  ])("allows service filter %s", (filter) => expect(serviceBalanceQuerySchema.safeParse({ filter }).success).toBe(true));
  it.each([
    "serviceId ne 'workIQ'", "serviceId eq 'a' or serviceId eq 'b'", "isConsumptionAllowed in (true)",
    "serviceId eq null", "tolower(serviceId) eq 'workiq'", "serviceId eq 'a' garbage",
  ])("rejects unsupported service filter %s", (filter) => expect(serviceBalanceQuerySchema.safeParse({ filter }).success).toBe(false));
  it("encodes initial options and preserves the entire continuation including top", () => {
    const url = new URL(policyPageUrl(undefined, {
      select: ["id", "displayName"], top: 2, count: false, orderby: "displayName asc,createdDateTime desc",
      filter: "displayName eq 'Pilot monthly limit'",
    }));
    expect(url.searchParams.get("$select")).toBe("id,displayName");
    expect(url.searchParams.get("$count")).toBe("false");
    expect(url.searchParams.get("$top")).toBe("2");
    const link = `${graphBaseUrl}/spendingPolicies?$top=2&$skiptoken=A%2fb%2B%3D`;
    expect(policyPageUrl(link)).toBe(link);
    expect(() => policyPageUrl(link, { top: 2 })).toThrow();
    expect(() => userServiceBalancePageUrl(actor.objectId, `${graphBaseUrl}/userBalances/${actor.objectId}/serviceBalances?$top=2`, { count: true })).toThrow();
    expect(policyAssignedGroupsPageUrl("policy", undefined, true)).toMatch(/\/assignedGroups\/\$ref$/);
  });
  it("rejects undocumented query and ordering options", () => {
    expect(policyQuerySchema.safeParse({ expand: "serviceSettings" }).success).toBe(false);
    expect(serviceBalanceQuerySchema.safeParse({ orderby: "consumedQuantity" }).success).toBe(false);
    expect(policyQuerySchema.safeParse({ select: ["id&$expand=serviceSettings"] }).success).toBe(false);
  });
});

describe("caller-bound single-use confirmation", () => {
  it("binds operation, canonical payload, parent ETag, tenant, user and OAuth client", () => {
    const confirmations = new WriteConfirmations();
    const prepared = confirmations.prepare(actor, "delete_spending_policy", existing);
    for (const other of [
      { ...actor, objectId: "other" }, { ...actor, tenantId: "other" }, { ...actor, clientId: "other" },
    ]) {
      expect(() => confirmations.consume(other, "delete_spending_policy", existing, prepared.confirmationToken, true)).toThrow();
    }
    expect(() => confirmations.consume(actor, "delete_spending_policy", { ...existing, etag: 'W/"2"' }, prepared.confirmationToken, true)).toThrow();
    expect(() => confirmations.consume(actor, "delete_policy_alert_settings", existing, prepared.confirmationToken, true)).toThrow();
    expect(() => confirmations.consume(actor, "delete_spending_policy", existing, prepared.confirmationToken, false)).toThrow();
    confirmations.consume(actor, "delete_spending_policy", existing, prepared.confirmationToken, true);
    expect(() => confirmations.consume(actor, "delete_spending_policy", existing, prepared.confirmationToken, true)).toThrow();
  });
  it("expires tokens and rejects payload modification while allowing object key reordering", () => {
    let now = 1000;
    const confirmations = new WriteConfirmations(() => now, 500);
    const parameters = { ...existing, body: { thresholds: [] } };
    const prepared = confirmations.prepare(actor, "update_policy_alert_settings", parameters);
    expect(() => confirmations.consume(actor, "update_policy_alert_settings", { ...parameters, body: { isEnabled: true } },
      prepared.confirmationToken, true)).toThrow();
    confirmations.consume(actor, "update_policy_alert_settings",
      { body: { thresholds: [] }, etag: existing.etag, policyId: existing.policyId }, prepared.confirmationToken, true);
    const expired = confirmations.prepare(actor, "delete_spending_policy", existing);
    now += 500;
    expect(() => confirmations.consume(actor, "delete_spending_policy", existing, expired.confirmationToken, true)).toThrow();
  });
  it("bounds pending confirmations per caller", () => {
    const confirmations = new WriteConfirmations();
    for (let i = 0; i < 50; i++) confirmations.prepare(actor, "delete_spending_policy", existing);
    expect(() => confirmations.prepare(actor, "delete_spending_policy", existing)).toThrow();
  });
  it("allows exactly one of two concurrent uses to reach a mutation", async () => {
    const confirmations = new WriteConfirmations();
    const prepared = confirmations.prepare(actor, "delete_spending_policy", existing);
    const mutate = vi.fn(async () => undefined);
    const use = async () => {
      confirmations.consume(actor, "delete_spending_policy", existing, prepared.confirmationToken, true);
      await mutate();
    };
    const results = await Promise.allSettled([use(), use()]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(mutate).toHaveBeenCalledTimes(1);
  });
});

describe("write configuration", () => {
  const environment = {
    ENTRA_TENANT_ID: config.tenantId, MCP_API_CLIENT_ID: config.apiClientId,
    MCP_ALLOWED_CLIENT_IDS: config.allowedClientIds.join(","), MCP_PUBLIC_URL: config.publicUrl,
    OBO_AUTH_MODE: "certificate", OBO_KEY_ID: config.oboAuthMode === "certificate" ? config.signingKeyId : "",
    OBO_CERTIFICATE_THUMBPRINT: "a".repeat(40),
  };
  it("defaults to enabled (demo) and requires an exact explicit boolean string", () => {
    expect(loadConfig(environment).enableCostManagementWrites).toBe(true);
    expect(loadConfig({ ...environment, ENABLE_COST_MANAGEMENT_WRITES: "false" }).enableCostManagementWrites).toBe(false);
    expect(loadConfig({ ...environment, ENABLE_COST_MANAGEMENT_WRITES: "true" }).enableCostManagementWrites).toBe(true);
    expect(() => loadConfig({ ...environment, ENABLE_COST_MANAGEMENT_WRITES: "1" })).toThrow();
  });
  it("defaults usage-detail reads, proxy hops and rate limits and validates them strictly", () => {
    expect(loadConfig(environment)).toMatchObject({
      enableUsageDetailReads: true, trustProxyHops: 1, rateLimitIpPerMinute: 120, rateLimitActorPerMinute: 120,
    });
    expect(loadConfig({ ...environment, ENABLE_USAGE_DETAIL_READS: "false" }).enableUsageDetailReads).toBe(false);
    expect(loadConfig({
      ...environment, TRUST_PROXY_HOPS: "2", MCP_RATE_LIMIT_IP_PER_MINUTE: "30", MCP_RATE_LIMIT_ACTOR_PER_MINUTE: "60",
    })).toMatchObject({ trustProxyHops: 2, rateLimitIpPerMinute: 30, rateLimitActorPerMinute: 60 });
    for (const invalid of [
      { ENABLE_USAGE_DETAIL_READS: "1" }, { TRUST_PROXY_HOPS: "-1" }, { TRUST_PROXY_HOPS: "1.5" },
      { MCP_RATE_LIMIT_IP_PER_MINUTE: "0" }, { MCP_RATE_LIMIT_ACTOR_PER_MINUTE: "abc" },
      { MCP_RATE_LIMIT_IP_PER_MINUTE: "100001" },
    ]) {
      expect(() => loadConfig({ ...environment, ...invalid })).toThrow();
    }
  });
});
