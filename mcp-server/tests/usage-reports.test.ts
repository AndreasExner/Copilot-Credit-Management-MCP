import { beforeEach, describe, expect, it, vi } from "vitest";
import { GraphClient, graphBaseUrl } from "../src/graph/client.js";
import { validateUsageDay, validateUsageWindow } from "../src/graph/usage.js";
import { createReadServer } from "../src/tools/reads.js";
import { PolicyUserBalanceReader } from "../src/tools/policy-user-balances.js";
import type { GetGraphToken } from "../src/auth/graph-obo.js";
import { actor, config, connectClient } from "./helpers.js";

const now = Date.parse("2026-12-08T12:00:00Z");
const otherUser = "ab26bfc5-2c56-4553-bd75-aa9946340b14";
const group = "0c7a2f4e-5b1d-4e8a-9c33-2d6f1a8b4e10";
const reports = `${graphBaseUrl}/usageReports`;
const window = { startDateTime: "2026-12-07T00:00:00Z", endDateTime: "2026-12-08T00:00:00Z" };

function body(result: Record<string, unknown>) {
  return JSON.parse((result.content as { text: string }[])[0]!.text) as Record<string, any>;
}

describe("usage-report time selectors", () => {
  it("accepts exactly one completed UTC day, including a day ending at the current midnight", () => {
    expect(() => validateUsageDay("2026-12-07", "2026-12-08", now)).not.toThrow();
    expect(() => validateUsageDay("2026-12-07", "2026-12-08", Date.parse("2026-12-08T00:00:00Z"))).not.toThrow();
    expect(() => validateUsageDay("2028-02-28", "2028-02-29", Date.parse("2028-03-01T00:00:00Z"))).not.toThrow();
  });
  it.each([
    ["2026-12-08", "2026-12-09", "latest completed UTC day is 2026-12-07"],
    ["2026-12-07", "2026-12-09", "exactly startDate plus one day"],
    ["2026-12-06", "2026-12-08", "exactly startDate plus one day"],
    ["2026-12-08", "2026-12-07", "exactly startDate plus one day"],
    ["2026-02-30", "2026-03-01", "real calendar dates"],
    ["2026-12-7", "2026-12-08", "real calendar dates"],
    ["2026-12-31", "2027-01-01", "latest completed UTC day is 2026-12-07"],
  ])("rejects day %s..%s deterministically", (start, end, message) => {
    expect(() => validateUsageDay(start, end, now)).toThrow(expect.objectContaining({
      status: 400, message: expect.stringContaining(message),
    }));
  });
  it("derives the latest completed day from the injected clock across a day boundary", () => {
    expect(() => validateUsageDay("2026-12-31", "2027-01-01", Date.parse("2027-01-01T00:00:00Z"))).not.toThrow();
    expect(() => validateUsageDay("2027-01-01", "2027-01-02", Date.parse("2027-01-01T23:59:59.999Z"))).toThrow(/2026-12-31/);
  });
  it.each([
    ["2026-12-07T00:00:00Z", "2026-12-08T00:00:00Z"],
    ["2026-12-07T12:00:00.1234567Z", "2026-12-08T11:59:59.9999999Z"],
    ["2026-12-08T11:00:00Z", "2026-12-08T12:00:00Z"],
    ["2026-11-30T12:00:00Z", "2026-12-01T00:00:00Z"],
    ["2026-11-30T00:00:00Z", "2026-12-01T00:00:00Z"],
  ])("accepts window %s..%s", (start, end) => {
    expect(() => validateUsageWindow(start, end, now)).not.toThrow();
  });
  it.each([
    ["2026-12-07T12:00:00Z", "2026-12-07T12:00:00Z", "earlier than"],
    ["2026-12-07T13:00:00Z", "2026-12-07T12:00:00Z", "earlier than"],
    ["2026-12-08T11:00:00Z", "2026-12-08T12:00:00.0000001Z", "later than the current time"],
    ["2026-12-07T11:00:00Z", "2026-12-08T11:00:00.0000001Z", "24 hours"],
    ["2026-12-05T00:00:00Z", "2026-12-07T00:00:00Z", "24 hours"],
    ["2026-11-30T23:00:00Z", "2026-12-01T01:00:00Z", "month boundary"],
    ["2026-11-30T23:00:00Z", "2026-12-01T00:00:00.0000001Z", "month boundary"],
    ["2026-12-07T00:00:00+00:00", "2026-12-08T00:00:00Z", "ending in Z"],
    ["2026-12-07T00:00:00.12345678Z", "2026-12-08T00:00:00Z", "seven fractional digits"],
    ["2026-12-07", "2026-12-08T00:00:00Z", "ending in Z"],
    ["2026-02-30T00:00:00Z", "2026-03-01T00:00:00Z", "ending in Z"],
  ])("rejects window %s..%s", (start, end, message) => {
    expect(() => validateUsageWindow(start, end, now)).toThrow(expect.objectContaining({
      status: 400, message: expect.stringContaining(message),
    }));
  });
});

describe("usage-report MCP tools", () => {
  const fetcher = vi.fn<typeof fetch>();
  const token = vi.fn<GetGraphToken>(async () => "mock-graph-token");
  let graph: GraphClient;
  const server = (detail = true) => createReadServer(actor, graph, new PolicyUserBalanceReader(graph), undefined,
    { usageDetailReads: detail, now: () => now });
  const sample = { value: [], dataStatus: { latestSourceDateTime: "2026-12-08T04:00:00Z" } };
  beforeEach(() => {
    fetcher.mockReset().mockImplementation(async () => Response.json(sample));
    token.mockClear();
    graph = new GraphClient({ ...config, enableCostManagementWrites: true }, token, fetcher);
  });
  async function call(name: string, args: Record<string, unknown>, detail = true) {
    const client = await connectClient(server(detail));
    try {
      return await client.callTool({ name, arguments: args });
    } finally {
      await client.close();
    }
  }
  const last = () => {
    const [uri, options] = fetcher.mock.calls.at(-1)!;
    const url = new URL(String(uri));
    return { url, path: `${url.origin}${url.pathname}`, options };
  };

  it.each([
    ["user", "userUsageRecords", "userId", actor.objectId, "UserData"],
    ["group", "groupUsageRecords", "groupId", group, "UserData"],
    ["service", "serviceUsageRecords", "serviceId", "work'IQ", "Reports"],
  ] as const)("lists %s records with documented query options and the least-privileged scope", async (dimension, collection, key, id, scope) => {
    const result = await call("list_usage_records", {
      dimension, startDate: "2026-12-07", endDate: "2026-12-08", top: 100, orderby: "consumedQuantity asc",
      id, count: true, select: ["consumedQuantity", "dataStatus/latestSourceDateTime"],
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ data: sample, report: { dimension, startDate: "2026-12-07" } });
    const { url, path, options } = last();
    expect(path).toBe(`${reports}/${collection}`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      startDate: "2026-12-07", endDate: "2026-12-08", $top: "100", $orderby: "consumedQuantity asc", $count: "true",
      $select: "consumedQuantity,dataStatus/latestSourceDateTime", $filter: `${key} eq '${id.replace(/'/g, "''")}'`,
    });
    expect(options?.method).toBe("GET");
    expect(token).toHaveBeenCalledWith(actor, [`https://graph.microsoft.com/CopilotCostManagement-${scope}.Read.All`],
      expect.any(AbortSignal));
  });
  it.each([
    [{ dimension: "user", id: "not-a-guid" }, "invalid_parameters"],
    [{ dimension: "user", startDate: "2026-12-08", endDate: "2026-12-09" }, "invalid_usage_day"],
    [{ dimension: "user", startDate: undefined }, "invalid_parameters"],
    [{ dimension: "user", startDate: "2026-12-07", endDate: "2026-12-08", top: 101 }, undefined],
    [{ dimension: "user", startDate: "2026-12-07", endDate: "2026-12-08", orderby: "userId asc" }, undefined],
    [{ dimension: "user", startDate: "2026-12-07", endDate: "2026-12-08", select: ["id&$expand=x"] }, undefined],
    [{ dimension: "team", startDate: "2026-12-07", endDate: "2026-12-08" }, undefined],
  ])("rejects invalid list input %# before any Graph call", async (args, code) => {
    const result = await call("list_usage_records", { startDate: "2026-12-07", endDate: "2026-12-08", ...args });
    expect(result.isError).toBe(true);
    if (code) expect(body(result)).toMatchObject({ code, status: 400 });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("names the latest completed UTC day when the requested day is not finished", async () => {
    const result = await call("list_usage_records", { dimension: "service", startDate: "2026-12-08", endDate: "2026-12-09" });
    expect(body(result).message).toContain("2026-12-07");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each([
    ["user", actor.objectId, "userUsageRecords", "UserData"],
    ["group", group, "groupUsageRecords", "UserData"],
    ["service", "cowork", "serviceUsageRecords", "Reports"],
  ] as const)("reads one %s record with its exact path, day and scope", async (dimension, id, collection, scope) => {
    const result = await call("get_usage_record", {
      dimension, id, startDate: "2026-12-07", endDate: "2026-12-08", select: ["consumedQuantity"],
    });
    expect(result.isError).not.toBe(true);
    const { url, path } = last();
    expect(path).toBe(`${reports}/${collection}/${id}`);
    expect(Object.fromEntries(url.searchParams)).toEqual({ startDate: "2026-12-07", endDate: "2026-12-08", $select: "consumedQuantity" });
    expect(token).toHaveBeenCalledWith(actor, [`https://graph.microsoft.com/CopilotCostManagement-${scope}.Read.All`],
      expect.any(AbortSignal));
  });
  it("reads funding records for one month with the Reports scope and no paging", async () => {
    const result = await call("list_funding_usage_records", { month: "2026-11", orderby: "consumedQuantity desc", count: true });
    expect(result.isError).not.toBe(true);
    const { url, path } = last();
    expect(path).toBe(`${reports}/fundingUsageRecords`);
    expect(Object.fromEntries(url.searchParams)).toEqual({ month: "2026-11", $orderby: "consumedQuantity desc", $count: "true" });
    expect(token).toHaveBeenCalledWith(actor, ["https://graph.microsoft.com/CopilotCostManagement-Reports.Read.All"],
      expect.any(AbortSignal));
    expect(await call("list_funding_usage_records", { month: "2026-13" })).toMatchObject({ isError: true });
    fetcher.mockClear();
    await call("list_funding_usage_records", { month: "2026-11", top: 5 });
    expect(last().url.searchParams.has("$top")).toBe(false);
  });
  it("defaults detail reads to the caller and supports expand/select, services and sessions", async () => {
    await call("get_user_usage_detail", { ...window, expand: "services,sessions", select: ["consumedQuantity", "dataStatus"] });
    let seen = last();
    expect(seen.path).toBe(`${reports}/userUsageDetails/${actor.objectId}`);
    expect(Object.fromEntries(seen.url.searchParams)).toEqual({
      ...window, $expand: "services,sessions", $select: "consumedQuantity,dataStatus",
    });
    await call("list_user_usage_services", { ...window, userId: otherUser });
    seen = last();
    expect(seen.path).toBe(`${reports}/userUsageDetails/${otherUser}/services`);
    expect(Object.fromEntries(seen.url.searchParams)).toEqual(window);
    await call("list_user_usage_sessions", { ...window, top: 1 });
    seen = last();
    expect(seen.path).toBe(`${reports}/userUsageDetails/${actor.objectId}/sessions`);
    expect(Object.fromEntries(seen.url.searchParams)).toEqual({ ...window, $top: "1" });
    for (const entry of token.mock.calls) {
      expect(entry[1]).toEqual(["https://graph.microsoft.com/CopilotCostManagement-UserData.Read.All"]);
    }
  });
  it.each([
    ["get_user_usage_detail", { ...window, expand: "orders" }],
    ["get_user_usage_detail", { startDateTime: "2026-12-07T00:00:00Z", endDateTime: "2026-12-08T12:00:00.0000001Z" }],
    ["list_user_usage_services", { startDateTime: "2026-11-30T23:00:00Z", endDateTime: "2026-12-01T01:00:00Z" }],
    ["list_user_usage_services", { ...window, userId: "someone@example.com" }],
    ["list_user_usage_sessions", { ...window, top: 101 }],
    ["list_user_usage_sessions", { startDateTime: window.startDateTime }],
  ])("rejects invalid detail input %s %#", async (name, args) => {
    expect((await call(name, args)).isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("accepts a bound nextLink unchanged and rejects other hosts, paths and combined query options", async () => {
    const link = `${reports}/userUsageRecords?startDate=2026-12-07&endDate=2026-12-08&$top=2&$skiptoken=opaque%2Ftoken`;
    expect((await call("list_usage_records", { dimension: "user", nextLink: link })).isError).not.toBe(true);
    expect(String(fetcher.mock.calls[0]![0])).toBe(link);
    fetcher.mockClear();
    const sessions = `${reports}/userUsageDetails/${actor.objectId}/sessions?startDateTime=a&endDateTime=b&$skiptoken=t`;
    expect((await call("list_user_usage_sessions", { nextLink: sessions })).isError).not.toBe(true);
    expect(String(fetcher.mock.calls[0]![0])).toBe(sessions);
    fetcher.mockClear();
    for (const [name, args] of [
      ["list_usage_records", { dimension: "user", nextLink: link.replace("graph.microsoft.com", "example.com") }],
      ["list_usage_records", { dimension: "group", nextLink: link }],
      ["list_usage_records", { dimension: "user", nextLink: `${link}#fragment` }],
      ["list_usage_records", { dimension: "user", nextLink: link, startDate: "2026-12-07" }],
      ["list_usage_records", { dimension: "user", nextLink: link, top: 3 }],
      ["list_user_usage_sessions", { nextLink: sessions, userId: otherUser }],
      ["list_user_usage_sessions", { nextLink: sessions, top: 5 }],
      ["list_user_usage_sessions", { nextLink: sessions, ...window }],
    ] as const) {
      expect((await call(name, args)).isError).toBe(true);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each([
    [404, "usageDataUnavailable", "zero consumption"],
    [503, "sourceUnavailable", "zero consumption"],
  ])("reports HTTP %i %s as an explicit error, never as zero", async (status, code, text) => {
    fetcher.mockResolvedValue(Response.json({ error: { code, message: "private" } }, { status, headers: { "request-id": "rid" } }));
    const result = await call("get_usage_record", { dimension: "user", id: actor.objectId, startDate: "2026-12-07", endDate: "2026-12-08" });
    expect(result.isError).toBe(true);
    expect(body(result)).toMatchObject({ code, status, requestId: "rid", message: expect.stringContaining(text) });
    expect(result.structuredContent).toBeUndefined();
  });
  it("passes dataStatus and null detail status through unchanged", async () => {
    fetcher.mockResolvedValue(Response.json({ userId: actor.objectId, consumedQuantity: 12.5, dataStatus: null, sessionCount: 2 }));
    const result = await call("get_user_usage_detail", window);
    expect(result.structuredContent).toMatchObject({ data: { consumedQuantity: 12.5, dataStatus: null } });
  });
  it("keeps the existing Graph response-size limit", async () => {
    fetcher.mockResolvedValue(new Response("x".repeat(1024 * 1024 + 1)));
    const result = await call("list_usage_records", { dimension: "user", startDate: "2026-12-07", endDate: "2026-12-08" });
    expect(body(result)).toMatchObject({ code: "response_too_large", status: 502 });
  });
  it("omits only the three detail tools when detail reads are disabled", async () => {
    const client = await connectClient(server(false));
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    await client.close();
    expect(names).toEqual(expect.arrayContaining(["list_usage_records", "get_usage_record", "list_funding_usage_records"]));
    expect(names).not.toEqual(expect.arrayContaining(["get_user_usage_detail"]));
    expect(names.filter((name) => name.includes("usage"))).toHaveLength(3);
  });
});
