import { beforeEach, describe, expect, it, vi } from "vitest";
import { GraphClient, creditRequestsPageUrl, graphBaseUrl } from "../src/graph/client.js";
import { creditBatchSchema, writeSchemas } from "../src/graph/contracts.js";
import { createReadServer } from "../src/tools/reads.js";
import { PolicyUserBalanceReader } from "../src/tools/policy-user-balances.js";
import { WriteConfirmations } from "../src/tools/writes.js";
import type { GetGraphToken } from "../src/auth/graph-obo.js";
import { actor, config, connectClient } from "./helpers.js";

const id = "9c424e3a-a83d-47ef-88ec-9192ec89f084";
const second = "14cf7865-b566-40b6-a14f-c8332137b641";
const etag = '"7f94e342"';
const readScope = "https://graph.microsoft.com/CopilotCostManagement-CreditReq.Read.All";
const writeScope = "https://graph.microsoft.com/CopilotCostManagement-CreditReq.ReadWrite.All";

function body(result: Record<string, unknown>) {
  return JSON.parse((result.content as { text: string }[])[0]!.text) as Record<string, any>;
}

describe("credit-request contracts", () => {
  it("builds the documented list query with the unqualified pending literal and fixed order", () => {
    const url = new URL(creditRequestsPageUrl(undefined, {
      top: 200, state: "pending", serviceId: "workIQ", select: ["id", "state", "requestedBy"], count: true,
    }));
    expect(`${url.origin}${url.pathname}`).toBe(`${graphBaseUrl}/creditRequests`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      $top: "200", $select: "id,state,requestedBy", $count: "true", $filter: "state eq 'pending' and serviceId eq 'workIQ'",
    });
    expect(new URL(creditRequestsPageUrl(undefined, { serviceId: "cowork" })).searchParams.get("$filter")).toBe("serviceId eq 'cowork'");
    expect(new URL(creditRequestsPageUrl()).search).toBe("");
  });
  it.each([
    { state: "approved" }, { state: "microsoft.graph.creditRequestState'pending'" }, { top: 0 }, { top: 201 },
    { serviceId: "work' or state eq 'x" }, { select: ["id", "serviceSettings"] }, { select: [] }, { orderby: "createdDateTime" },
  ])("rejects unsupported list option %#", (query) => {
    expect(() => creditRequestsPageUrl(undefined, query as never)).toThrow();
  });
  it("binds continuations to the credit-request collection and refuses combined options", () => {
    const link = `${graphBaseUrl}/creditRequests?$top=50&$skiptoken=opaque`;
    expect(creditRequestsPageUrl(link)).toBe(link);
    expect(() => creditRequestsPageUrl(link, { top: 5 })).toThrow(expect.objectContaining({ code: "invalid_query" }));
    expect(() => creditRequestsPageUrl(link.replace("creditRequests", "spendingPolicies"))).toThrow();
    expect(() => creditRequestsPageUrl(link.replace("graph.microsoft.com", "example.com"))).toThrow();
  });
  it.each(['W/"1"', "*", "", "7f94e342", '"a"\r\nx: y'])("accepts only strong quoted credit-request ETags: %j", (value) => {
    expect(writeSchemas.update_credit_request.safeParse({ requestId: id, etag: value, state: "approved" }).success).toBe(false);
    expect(writeSchemas.update_credit_request.safeParse({ requestId: id, etag, state: "approved" }).success).toBe(true);
  });
  it.each(["pending", "cancelled", "unknownFutureValue", null, undefined])("rejects target state %s", (state) => {
    expect(writeSchemas.update_credit_request.safeParse({ requestId: id, etag, state }).success).toBe(false);
  });
  it("bounds batches to 1-100 unique requests without extra fields", () => {
    const item = (requestId: string) => ({ requestId, etag, state: "rejected" });
    expect(creditBatchSchema.safeParse({ requests: [item(id), item(second)] }).success).toBe(true);
    expect(creditBatchSchema.safeParse({ requests: [] }).success).toBe(false);
    expect(creditBatchSchema.safeParse({ requests: [item(id), item(id)] }).success).toBe(false);
    expect(creditBatchSchema.safeParse({ requests: Array.from({ length: 100 }, (_, index) => item(`r${index}`)) }).success).toBe(true);
    expect(creditBatchSchema.safeParse({ requests: Array.from({ length: 101 }, (_, index) => item(`r${index}`)) }).success).toBe(false);
    expect(creditBatchSchema.safeParse({ requests: [{ ...item(id), etag: 'W/"1"' }] }).success).toBe(false);
    expect(creditBatchSchema.safeParse({ requests: [{ ...item(id), extra: true }] }).success).toBe(false);
  });
});

describe("credit-request Graph operations", () => {
  const fetcher = vi.fn<typeof fetch>();
  const token = vi.fn<GetGraphToken>(async () => "mock-graph-token");
  let graph: GraphClient;
  beforeEach(() => {
    fetcher.mockReset();
    token.mockClear();
    graph = new GraphClient({ ...config, enableCostManagementWrites: true }, token, fetcher);
  });

  it("reads a list and one request with the Read scope and returns the strong ETag", async () => {
    fetcher.mockResolvedValueOnce(Response.json({ value: [{ "@odata.etag": etag, id }] }))
      .mockResolvedValueOnce(Response.json({ "@odata.etag": etag, id }, { headers: { etag } }));
    await graph.listCreditRequests(actor, { state: "pending" });
    const result = await graph.getCreditRequest(actor, id, { select: ["id", "state"] });
    expect(result).toMatchObject({ etag, data: { "@odata.etag": etag } });
    const url = new URL(String(fetcher.mock.calls[1]![0]));
    expect(`${url.origin}${url.pathname}`).toBe(`${graphBaseUrl}/creditRequests/${id}`);
    expect(url.searchParams.get("$select")).toBe("id,state");
    expect(token.mock.calls.map((call) => call[1])).toEqual([[readScope], [readScope]]);
    expect(() => graph.getCreditRequest(actor, id, { select: ["serviceSettings"] as never })).toThrow();
  });
  it("PATCHes one decision with If-Match, the ReadWrite scope and no refresh read", async () => {
    fetcher.mockResolvedValue(new Response(null, { status: 204, headers: { etag: '"9ca5a72e"' } }));
    const result = await graph.write(actor, "update_credit_request", { requestId: id, etag, state: "approved" });
    expect(result).toMatchObject({ data: null, etag: '"9ca5a72e"' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [uri, options] = fetcher.mock.calls[0]!;
    expect(uri).toBe(`${graphBaseUrl}/creditRequests/${id}`);
    expect(options).toMatchObject({ method: "PATCH", redirect: "error", body: JSON.stringify({ state: "approved" }) });
    expect((options?.headers as Record<string, string>)["If-Match"]).toBe(etag);
    expect(token).toHaveBeenCalledWith(actor, [writeScope], expect.any(AbortSignal));
  });
  it("POSTs a batch without If-Match and returns every item status without retrying", async () => {
    const payload = { succeededCount: 1, failedCount: 1, responses: [
      { requestId: id, status: "succeeded", etag: '"9ca5a72e"' },
      { requestId: second, status: "preconditionFailed", message: "stale" },
    ] };
    fetcher.mockResolvedValue(Response.json(payload));
    const requests = [{ requestId: id, etag, state: "approved" as const }, { requestId: second, etag: '"x"', state: "rejected" as const }];
    const result = await graph.write(actor, "batch_record_credit_request_decisions", { requests });
    expect(result.data).toEqual(payload);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [uri, options] = fetcher.mock.calls[0]!;
    expect(uri).toBe(`${graphBaseUrl}/creditRequests/batchRecordDecisions`);
    expect(options).toMatchObject({ method: "POST", body: JSON.stringify({ requests }) });
    expect((options?.headers as Record<string, string>)["If-Match"]).toBeUndefined();
    expect(token).toHaveBeenCalledWith(actor, [writeScope], expect.any(AbortSignal));
  });
  it.each([
    [428, "preconditionRequired", "If-Match"],
    [412, "preconditionFailed", "stale"],
    [409, "invalidTransition", "state"],
    [503, "serviceNotAvailable", "unavailable"],
  ])("maps HTTP %i %s to an explicit non-retried error", async (status, code, text) => {
    fetcher.mockResolvedValue(Response.json({ error: { code } }, { status }));
    await expect(graph.write(actor, "update_credit_request", { requestId: id, etag, state: "rejected" }))
      .rejects.toMatchObject({ status, code, message: expect.stringContaining(text) });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("credit-request MCP tools", () => {
  const fetcher = vi.fn<typeof fetch>();
  const token = vi.fn<GetGraphToken>(async () => "mock-graph-token");
  const graph = new GraphClient({ ...config, enableCostManagementWrites: true }, token, fetcher);
  const confirmations = new WriteConfirmations();
  const server = () => createReadServer(actor, graph, new PolicyUserBalanceReader(graph), { enabled: true, confirmations });
  beforeEach(() => {
    fetcher.mockReset();
    token.mockClear();
  });

  it("registers the two reads and two annotated mutations and lists credit requests", async () => {
    fetcher.mockResolvedValue(Response.json({ value: [] }));
    const client = await connectClient(server());
    const tools = (await client.listTools()).tools;
    expect(tools.find((tool) => tool.name === "list_credit_requests")?.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((tool) => tool.name === "get_credit_request")?.annotations?.readOnlyHint).toBe(true);
    for (const name of ["update_credit_request", "batch_record_credit_request_decisions"]) {
      expect(tools.find((tool) => tool.name === name)?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    }
    const result = await client.callTool({ name: "list_credit_requests", arguments: { state: "pending", top: 10, count: true } });
    expect(result.isError).not.toBe(true);
    expect(new URL(String(fetcher.mock.calls[0]![0])).searchParams.get("$filter")).toBe("state eq 'pending'");
    expect((await client.callTool({ name: "list_credit_requests", arguments: { state: "approved" } })).isError).toBe(true);
    expect((await client.callTool({ name: "get_credit_request", arguments: { requestId: id, select: ["bogus"] } })).isError).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await client.close();
  });
  it("previews that approval alone grants no credits and rejects weak ETags during preparation", async () => {
    const client = await connectClient(server());
    const prepared = await client.callTool({ name: "prepare_cost_management_write", arguments: {
      operation: "update_credit_request", parameters: { requestId: id, etag, state: "approved" },
    } });
    expect(body(prepared).consequences).toMatch(/does not by itself grant credits/);
    const weak = await client.callTool({ name: "prepare_cost_management_write", arguments: {
      operation: "update_credit_request", parameters: { requestId: id, etag: 'W/"1"', state: "approved" },
    } });
    expect(body(weak)).toMatchObject({ code: "invalid_parameters", status: 400 });
    expect(fetcher).not.toHaveBeenCalled();
    await client.close();
  });
  it("surfaces every batch item, flags a partial result and never repeats the mutation", async () => {
    fetcher.mockResolvedValue(Response.json({ succeededCount: 1, failedCount: 2, responses: [
      { requestId: id, status: "succeeded", etag: '"9ca5a72e"' },
      { requestId: second, status: "preconditionFailed", message: "stale" },
    ] }));
    const requests = [
      { requestId: id, etag, state: "approved" }, { requestId: second, etag: '"old"', state: "rejected" },
      { requestId: "66828cce-17e0-459e-af46-a18328b29d43", etag: '"z"', state: "approved" },
    ];
    const client = await connectClient(server());
    const preview = body(await client.callTool({ name: "prepare_cost_management_write", arguments: {
      operation: "batch_record_credit_request_decisions", parameters: { requests },
    } }));
    expect(preview.consequences).toMatch(/NOT atomic/);
    const result = await client.callTool({ name: "batch_record_credit_request_decisions", arguments: {
      requests, confirmationToken: preview.confirmationToken, confirmed: true,
    } });
    expect(result.isError).not.toBe(true);
    const outcome = body(result).batchOutcome;
    expect(outcome).toMatchObject({
      status: "partial_or_failed", succeededCount: 1, failedCount: 2, retry: "none",
      unreportedRequestIds: ["66828cce-17e0-459e-af46-a18328b29d43"],
    });
    expect(outcome.items).toHaveLength(2);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const replay = await client.callTool({ name: "batch_record_credit_request_decisions", arguments: {
      requests, confirmationToken: preview.confirmationToken, confirmed: true,
    } });
    expect(replay.isError).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await client.close();
  });
  it("binds the confirmation token to the exact ETags and decisions", async () => {
    const client = await connectClient(server());
    const parameters = { requestId: id, etag, state: "approved" };
    const preview = body(await client.callTool({ name: "prepare_cost_management_write", arguments: {
      operation: "update_credit_request", parameters,
    } }));
    for (const change of [{ etag: '"other"' }, { state: "rejected" }, { requestId: second }]) {
      const result = await client.callTool({ name: "update_credit_request", arguments: {
        ...parameters, ...change, confirmationToken: preview.confirmationToken, confirmed: true,
      } });
      expect(result.isError).toBe(true);
    }
    expect(fetcher).not.toHaveBeenCalled();
    await client.close();
  });
});
