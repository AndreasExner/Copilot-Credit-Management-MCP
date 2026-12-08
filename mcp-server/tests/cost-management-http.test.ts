import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../src/server.js";
import { createReadServer } from "../src/tools/reads.js";
import { PolicyUserBalanceReader } from "../src/tools/policy-user-balances.js";
import { WriteConfirmations } from "../src/tools/writes.js";
import { GraphClient, graphBaseUrl } from "../src/graph/client.js";
import type { GetGraphToken } from "../src/auth/graph-obo.js";
import { writeSchemas, type WriteOperation } from "../src/graph/contracts.js";
import { ServiceError } from "../src/errors.js";
import { actor, config } from "./helpers.js";

const policyBody = {
  "@odata.type": "#microsoft.graph.selectedGroupsSpendingPolicy",
  displayName: "Pilot monthly limit",
  periodLimit: { "@odata.type": "#microsoft.graph.limitedCostManagementQuantity", value: 0, unit: "copilotCredit" },
  perUserLimit: { "@odata.type": "#microsoft.graph.unlimitedCostManagementQuantity", unit: "copilotCredit" },
  serviceSettings: [{ serviceId: "workIQ", state: "enabled" }],
};
const existing = { policyId: "returned-policy", etag: 'W/"1"' };
const creditRequestId = "9c424e3a-a83d-47ef-88ec-9192ec89f084";
const writeArguments: Record<WriteOperation, Record<string, unknown>> = {
  create_spending_policy: { body: policyBody },
  update_spending_policy: { ...existing, body: { displayName: "New monthly limit" } },
  delete_spending_policy: existing,
  add_policy_assigned_group: { ...existing, groupId: actor.objectId },
  remove_policy_assigned_group: { ...existing, groupId: actor.objectId },
  create_policy_service_setting: { ...existing, body: { serviceId: "workIQ", state: "enabled" } },
  update_policy_service_setting: { ...existing, serviceId: "workIQ", body: { state: "disabled" } },
  update_policy_alert_settings: { ...existing, body: { isEnabled: false } },
  delete_policy_alert_settings: existing,
  add_policy_alert_recipient: { ...existing, userId: actor.objectId },
  remove_policy_alert_recipient: { ...existing, userId: actor.objectId },
  update_credit_request: { requestId: creditRequestId, etag: '"7f94e342"', state: "approved" },
  batch_record_credit_request_decisions: { requests: [{ requestId: creditRequestId, etag: '"7f94e342"', state: "rejected" }] },
};
const reads = [
  ["get_spending_policy", { policyId: existing.policyId, select: ["id", "displayName"] }, "/spendingPolicies/returned-policy", "Policy"],
  ["list_policy_service_settings", { policyId: existing.policyId, select: ["serviceId"] }, "/spendingPolicies/returned-policy/serviceSettings", "Policy"],
  ["get_policy_service_setting", { policyId: existing.policyId, serviceId: "workIQ", select: ["state"] }, "/spendingPolicies/returned-policy/serviceSettings/workIQ", "Policy"],
  ["get_policy_alert_settings", { policyId: existing.policyId, select: ["thresholds"] }, "/spendingPolicies/returned-policy/emailThresholdSettings", "Policy"],
  ["list_policy_alert_recipients", { policyId: existing.policyId, references: true }, "/spendingPolicies/returned-policy/emailThresholdSettings/recipients/$ref", "Policy"],
  ["get_user_balance", { expand: "serviceBalances", select: ["id", "unevaluatedServices"] }, `/userBalances/${actor.objectId}`, "UserData"],
  ["get_user_service_balance", { serviceId: "workIQ", select: ["dataStatus", "accessDecisionReason"] }, `/userBalances/${actor.objectId}/serviceBalances/workIQ`, "UserData"],
] as const;

function text(result: Record<string, unknown>) {
  const content = result.content as { type: string; text: string }[];
  return JSON.parse(content[0]!.text) as Record<string, unknown>;
}

describe("cost-management MCP HTTP operation coverage", () => {
  let enabled = false;
  let detail = true;
  const partial = {
    isConsumptionAllowed: false, accessDecisionReason: "unevaluated",
    unevaluatedServices: ["workIQ"], dataStatus: { lastModifiedDateTime: "2026-10-21T00:00:00Z" },
  };
  const fetcher = vi.fn<typeof fetch>();
  const token = vi.fn<GetGraphToken>(async () => "mock-graph-token");
  const graph = new GraphClient({ ...config, enableCostManagementWrites: true }, token, fetcher);
  const policyBalances = new PolicyUserBalanceReader(graph);
  const confirmations = new WriteConfirmations();
  const otherActor = { ...actor, objectId: "ab26bfc5-2c56-4553-bd75-aa9946340b14" };
  const app = createApp(config, {
    authenticate: async (header) => header?.endsWith("other") ? otherActor : actor,
    createServer: (caller) => createReadServer(caller, graph, policyBalances, { enabled, confirmations },
      { usageDetailReads: detail }),
    log: vi.fn(),
  });
  const http = app.listen(0, "127.0.0.1");
  let base: string;
  beforeAll(async () => {
    if (!http.listening) await new Promise<void>((resolve) => http.once("listening", resolve));
    base = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
  });
  beforeEach(() => {
    enabled = false;
    detail = true;
    fetcher.mockReset().mockImplementation(async (_uri, options) =>
      options?.method === "GET" ? Response.json(partial, { headers: { etag: 'W/"1"' } })
        : new Response(null, { status: 204, headers: { etag: 'W/"2"' } }));
    token.mockClear();
  });
  afterAll(async () => {
    http.closeAllConnections();
    await new Promise<void>((resolve, reject) => http.close((error) => error ? reject(error) : resolve()));
  });
  async function withClient(run: (client: Client) => Promise<void>, other = false) {
    const client = new Client({ name: "cost-contract-test", version: "1" });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(base), {
        requestInit: { headers: { authorization: other ? "Bearer other" : "Bearer caller" } },
      }));
      await run(client);
    } finally {
      await client.close();
    }
  }
  it("exposes 22 reads by default and cannot dispatch disabled writes by name", async () => {
    await withClient(async (client) => {
      const tools = (await client.listTools()).tools;
      expect(tools).toHaveLength(22);
      expect(tools.every((tool) => tool.annotations?.readOnlyHint)).toBe(true);
      expect(tools.some((tool) => tool.name === "prepare_cost_management_write")).toBe(false);
      const result = await client.callTool({
        name: "delete_spending_policy", arguments: { ...existing, confirmed: true, confirmationToken: "a".repeat(43) },
      });
      expect(result.isError).toBe(true);
      expect(fetcher).not.toHaveBeenCalled();
    });
  });
  it("exposes 19 reads without usage-detail tools and cannot dispatch them by name", async () => {
    detail = false;
    await withClient(async (client) => {
      const tools = (await client.listTools()).tools;
      expect(tools).toHaveLength(19);
      for (const name of ["get_user_usage_detail", "list_user_usage_services", "list_user_usage_sessions"]) {
        expect(tools.some((tool) => tool.name === name)).toBe(false);
        const result = await client.callTool({ name, arguments: {
          startDateTime: "2026-07-01T00:00:00Z", endDateTime: "2026-07-02T00:00:00Z",
        } });
        expect(result.isError).toBe(true);
      }
      expect(tools.some((tool) => tool.name === "list_usage_records")).toBe(true);
      expect(fetcher).not.toHaveBeenCalled();
    });
  });
  it("exposes all 13 explicit mutation tools plus preparation only after opt-in (36 tools)", async () => {
    enabled = true;
    await withClient(async (client) => {
      const tools = (await client.listTools()).tools;
      expect(tools).toHaveLength(36);
      expect(tools.filter((tool) => tool.annotations?.readOnlyHint)).toHaveLength(23);
      for (const name of Object.keys(writeSchemas)) {
        expect(tools.find((tool) => tool.name === name)?.annotations?.readOnlyHint).toBe(false);
      }
      expect(Object.keys(writeSchemas)).toHaveLength(13);
      expect(tools.find((tool) => tool.name === "delete_spending_policy")?.annotations?.destructiveHint).toBe(true);
      expect(tools.find((tool) => tool.name === "prepare_cost_management_write")?.annotations?.readOnlyHint).toBe(true);
    });
  });
  it.each(reads)("dispatches %s with its exact resource, query and least-privileged read scope", async (name, args, path, scope) => {
    await withClient(async (client) => {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({ data: partial, etag: 'W/"1"' });
      const [uri, options] = fetcher.mock.calls[0]!;
      const url = new URL(String(uri));
      expect(`${url.origin}${url.pathname}`).toBe(`${graphBaseUrl}${path}`);
      if ("select" in args) expect(url.searchParams.get("$select")).toBe(args.select.join(","));
      if ("expand" in args) expect(url.searchParams.get("$expand")).toBe("serviceBalances");
      expect(options?.method).toBe("GET");
      expect(token).toHaveBeenCalledWith(actor,
        [`https://graph.microsoft.com/CopilotCostManagement-${scope}.Read.All`], expect.any(AbortSignal));
    });
  });
  it("forwards documented initial queries on the existing policy/service-balance tools", async () => {
    await withClient(async (client) => {
      expect((await client.callTool({ name: "list_spending_policies", arguments: {
        select: ["id"], top: 2, count: true, orderby: "createdDateTime desc",
        filter: "status eq microsoft.graph.spendingPolicyStatus'enabled'",
      } })).isError).not.toBe(true);
      const policy = new URL(String(fetcher.mock.calls[0]![0]));
      expect(policy.searchParams.get("$filter")).toBe("status eq microsoft.graph.spendingPolicyStatus'enabled'");
      expect(policy.searchParams.get("$top")).toBe("2");
      expect((await client.callTool({ name: "list_user_service_balances", arguments: {
        select: ["serviceId"], top: 3, count: false, orderby: "serviceId asc",
        filter: "serviceId in ('workIQ','cowork') and isConsumptionAllowed eq false",
      } })).isError).not.toBe(true);
      const services = new URL(String(fetcher.mock.calls[1]![0]));
      expect(services.searchParams.get("$filter")).toBe("serviceId in ('workIQ','cowork') and isConsumptionAllowed eq false");
      expect(services.searchParams.get("$count")).toBe("false");
      expect(services.searchParams.get("$orderby")).toBe("serviceId asc");
    });
  });
  it("reads plain recipients and assigned-group references without requesting directory scopes", async () => {
    await withClient(async (client) => {
      await client.callTool({ name: "list_policy_alert_recipients", arguments: { policyId: existing.policyId } });
      expect(String(fetcher.mock.calls[0]![0])).toBe(`${graphBaseUrl}/spendingPolicies/${existing.policyId}/emailThresholdSettings/recipients`);
      await client.callTool({ name: "list_policy_assigned_groups", arguments: { policyId: existing.policyId, references: true } });
      expect(String(fetcher.mock.calls[1]![0])).toBe(`${graphBaseUrl}/spendingPolicies/${existing.policyId}/microsoft.graph.selectedGroupsSpendingPolicy/assignedGroups/$ref`);
      expect(token.mock.calls.map((call) => call[1])).toEqual([
        ["https://graph.microsoft.com/CopilotCostManagement-Policy.Read.All"],
        ["https://graph.microsoft.com/CopilotCostManagement-Assignment.Read.All"],
      ]);
    });
  });
  it.each(Object.keys(writeSchemas) as WriteOperation[])("requires preparation + explicit confirmation for %s across stateless requests", async (operation) => {
    enabled = true;
    await withClient(async (client) => {
      const parameters = writeArguments[operation];
      const noToken = await client.callTool({ name: operation, arguments: { ...parameters, confirmed: true } });
      expect(noToken.isError).toBe(true);
      const preparation = await client.callTool({ name: "prepare_cost_management_write", arguments: { operation, parameters } });
      expect(preparation.isError).not.toBe(true);
      const preview = text(preparation);
      expect(preview).toMatchObject({ operation, parameters, requiresExplicitConfirmation: true });
      expect(fetcher).not.toHaveBeenCalled();
      const noApproval = await client.callTool({ name: operation,
        arguments: { ...parameters, confirmationToken: preview.confirmationToken, confirmed: false } });
      expect(noApproval.isError).toBe(true);
      expect(fetcher).not.toHaveBeenCalled();
      const execution = await client.callTool({ name: operation,
        arguments: { ...parameters, confirmationToken: preview.confirmationToken, confirmed: true } });
      expect(execution.isError).not.toBe(true);
      expect(execution.structuredContent).toMatchObject({ data: null, etag: 'W/"2"' });
      const replay = await client.callTool({ name: operation,
        arguments: { ...parameters, confirmationToken: preview.confirmationToken, confirmed: true } });
      expect(replay.isError).toBe(true);
      expect(fetcher).toHaveBeenCalledTimes(1);
    });
  });
  it("rejects caller isolation and payload/ETag substitutions without dispatch", async () => {
    enabled = true;
    let confirmationToken: unknown;
    await withClient(async (client) => {
      confirmationToken = text(await client.callTool({ name: "prepare_cost_management_write",
        arguments: { operation: "update_policy_alert_settings", parameters: writeArguments.update_policy_alert_settings } })).confirmationToken;
    });
    await withClient(async (client) => {
      const result = await client.callTool({ name: "update_policy_alert_settings",
        arguments: { ...writeArguments.update_policy_alert_settings, confirmationToken, confirmed: true } });
      expect(result.isError).toBe(true);
    }, true);
    await withClient(async (client) => {
      for (const change of [{ etag: 'W/"new"' }, { body: { isEnabled: true } }]) {
        expect((await client.callTool({ name: "update_policy_alert_settings",
          arguments: { ...writeArguments.update_policy_alert_settings, ...change, confirmationToken, confirmed: true } })).isError).toBe(true);
      }
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("consumes the token even when Graph denies a write, requiring fresh approval", async () => {
    enabled = true;
    fetcher.mockResolvedValue(Response.json({ error: { code: "Authorization_RequestDenied" } }, { status: 403 }));
    await withClient(async (client) => {
      const preview = text(await client.callTool({ name: "prepare_cost_management_write",
        arguments: { operation: "delete_spending_policy", parameters: existing } }));
      const args = { ...existing, confirmationToken: preview.confirmationToken, confirmed: true };
      const denied = await client.callTool({ name: "delete_spending_policy", arguments: args });
      expect(denied.isError).toBe(true);
      expect(text(denied)).toMatchObject({ code: "Authorization_RequestDenied", status: 403 });
      expect((await client.callTool({ name: "delete_spending_policy", arguments: args })).isError).toBe(true);
      expect(fetcher).toHaveBeenCalledTimes(1);
    });
  });
  it("rejects missing delegated write consent during OBO before Graph dispatch and consumes confirmation", async () => {
    enabled = true;
    token.mockRejectedValueOnce(new ServiceError("consent_required", "Delegated Graph write consent is required.", 403));
    await withClient(async (client) => {
      const preview = text(await client.callTool({ name: "prepare_cost_management_write",
        arguments: { operation: "delete_spending_policy", parameters: existing } }));
      const args = { ...existing, confirmationToken: preview.confirmationToken, confirmed: true };
      const denied = await client.callTool({ name: "delete_spending_policy", arguments: args });
      expect(denied.isError).toBe(true);
      expect(text(denied)).toMatchObject({ code: "consent_required", status: 403 });
      expect(token).toHaveBeenCalledWith(actor,
        ["https://graph.microsoft.com/CopilotCostManagement-Policy.ReadWrite.All"], expect.any(AbortSignal));
      expect(fetcher).not.toHaveBeenCalled();
      expect((await client.callTool({ name: "delete_spending_policy", arguments: args })).isError).toBe(true);
      expect(token).toHaveBeenCalledTimes(1);
    });
  });
  it("warns in the preview when billing instrument and billing methods do not fit together", async () => {
    enabled = true;
    const instrument = { billingSubscriptionId: "11111111-2222-3333-4444-555555555555", billingResourceGroup: "Finance", billingRegion: "UnitedStates" };
    await withClient(async (client) => {
      const prepare = async (body: Record<string, unknown>) => text(await client.callTool({
        name: "prepare_cost_management_write", arguments: { operation: "create_spending_policy", parameters: { body } },
      }));
      expect((await prepare({ ...policyBody, billingMethods: "prepaidCredits", billingInstrument: instrument })).warnings)
        .toEqual(expect.arrayContaining([expect.stringContaining("only when billingMethods includes payAsYouGo")]));
      expect((await prepare({ ...policyBody, billingMethods: "payAsYouGo" })).warnings)
        .toEqual(expect.arrayContaining([expect.stringContaining("without billingInstrument")]));
      expect((await prepare({ ...policyBody, billingMethods: "payAsYouGo", billingInstrument: instrument,
        assignedGroups: [{ "@odata.id": `https://graph.microsoft.com/beta/groups/${actor.objectId}` }] })).warnings)
        .toEqual(expect.arrayContaining([expect.stringContaining("Assignment.ReadWrite.All")]));
      expect(await prepare(policyBody)).not.toHaveProperty("warnings");
      expect(fetcher).not.toHaveBeenCalled();
    });
  });
  it("never silently strips unsupported audit/status fields during preparation", async () => {
    enabled = true;
    await withClient(async (client) => {
      const result = await client.callTool({ name: "prepare_cost_management_write", arguments: {
        operation: "update_spending_policy", parameters: { ...existing, body: { status: "enabled" } },
      } });
      expect(result.isError).toBe(true);
      expect(text(result)).toMatchObject({ code: "invalid_parameters", status: 400 });
      expect(fetcher).not.toHaveBeenCalled();
    });
  });
});
