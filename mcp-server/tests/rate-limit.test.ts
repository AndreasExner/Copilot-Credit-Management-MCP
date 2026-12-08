import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { clientAddressKey, createApp } from "../src/server.js";
import { ServiceError } from "../src/errors.js";
import { actor, config } from "./helpers.js";

const otherActor = { ...actor, objectId: "ab26bfc5-2c56-4553-bd75-aa9946340b14" };
const ping = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" });
const servers: Server[] = [];

async function serve(limits: { ip: number; actor: number }) {
  const log = vi.fn();
  const authenticate = vi.fn(async (header: string | undefined) => {
    if (header === "Bearer user-a") return actor;
    if (header === "Bearer user-b") return otherActor;
    throw new ServiceError("unauthorized", "A delegated MCP access token is required.", 401);
  });
  const app = createApp({ ...config, trustProxyHops: 1, rateLimitIpPerMinute: limits.ip, rateLimitActorPerMinute: limits.actor }, {
    authenticate,
    createServer: () => new McpServer({ name: "rate-limit-test", version: "1" }),
    log,
  });
  const http = app.listen(0, "127.0.0.1");
  servers.push(http);
  if (!http.listening) await new Promise<void>((resolve) => http.once("listening", resolve));
  const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  const post = (ip: string, bearer?: string) => fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json", accept: "application/json, text/event-stream", "x-forwarded-for": ip,
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    body: ping,
  });
  return { base, log, authenticate, post };
}

afterEach(async () => {
  for (const http of servers.splice(0)) {
    http.closeAllConnections();
    await new Promise<void>((resolve, reject) => http.close((error) => error ? reject(error) : resolve()));
  }
});

describe("MCP rate limiting", () => {
  it("leaves 401 responses unchanged below the per-IP limit and rejects above it before authentication", async () => {
    const { post, log, authenticate } = await serve({ ip: 3, actor: 100 });
    for (let attempt = 0; attempt < 3; attempt++) {
      const response = await post("203.0.113.10");
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toContain("resource_metadata=");
      expect(response.headers.get("x-correlation-id")).toBeTruthy();
      await response.arrayBuffer();
    }
    const limited = await post("203.0.113.10", "user-a");
    expect(limited.status).toBe(429);
    const retryAfter = Number(limited.headers.get("retry-after"));
    expect(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60).toBe(true);
    expect(limited.headers.get("x-correlation-id")).toMatch(/^[0-9a-f-]{36}$/);
    expect(limited.headers.get("cache-control")).toBe("no-store");
    const payload = await limited.json();
    expect(payload).toMatchObject({
      error: { code: "rate_limited", status: 429, retryAfterSeconds: retryAfter },
      correlationId: limited.headers.get("x-correlation-id"),
    });
    expect(authenticate).toHaveBeenCalledTimes(3);
    expect(log).toHaveBeenCalledWith({ event: "rate_limited", scope: "ip", status: 429, correlationId: payload.correlationId });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/user-a|Bearer|203\.0\.113/);
  });
  it("isolates clients by forwarded IP address", async () => {
    const { post } = await serve({ ip: 2, actor: 100 });
    for (let attempt = 0; attempt < 2; attempt++) expect((await post("198.51.100.1", "user-a")).status).toBe(200);
    expect((await post("198.51.100.1", "user-a")).status).toBe(429);
    expect((await post("198.51.100.2", "user-a")).status).toBe(200);
    expect((await post("198.51.100.1", "user-b")).status).toBe(429);
  });
  it("limits each authenticated tenant+object independently of the client IP", async () => {
    const { post, log } = await serve({ ip: 100, actor: 2 });
    expect((await post("192.0.2.1", "user-a")).status).toBe(200);
    expect((await post("192.0.2.2", "user-a")).status).toBe(200);
    const limited = await post("192.0.2.3", "user-a");
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(await limited.json()).toMatchObject({ error: { code: "rate_limited" } });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ event: "rate_limited", scope: "actor" }));
    expect((await post("192.0.2.1", "user-b")).status).toBe(200);
    expect((await post("192.0.2.1", "user-b")).status).toBe(200);
    expect((await post("192.0.2.1", "user-b")).status).toBe(429);
  });
  it("counts a client by address even when the proxy appends a changing source port", async () => {
    const { post } = await serve({ ip: 3, actor: 100 });
    expect((await post("203.0.113.77:40001")).status).toBe(401);
    expect((await post("203.0.113.77:40002")).status).toBe(401);
    expect((await post("203.0.113.77:40003")).status).toBe(401);
    expect((await post("203.0.113.77:40004")).status).toBe(429);
    expect((await post("203.0.113.78:40001")).status).toBe(401);
  });
  it("normalizes proxy-supplied client addresses to a stable key", () => {
    expect(clientAddressKey("203.0.113.5:54321")).toBe(clientAddressKey("203.0.113.5"));
    expect(clientAddressKey("[2001:db8:abcd:12::1]:5000")).toBe(clientAddressKey("2001:db8:abcd:12::2"));
    expect(clientAddressKey("2001:db8:abcd:12::1")).not.toBe(clientAddressKey("2001:db8:abce:12::1"));
    expect(clientAddressKey("203.0.113.5")).not.toBe(clientAddressKey("203.0.113.6"));
    expect(clientAddressKey(undefined)).toBe(clientAddressKey(""));
  });
  it("does not rate-limit health probes, project notices or OAuth metadata", async () => {
    const { base, post } = await serve({ ip: 1, actor: 1 });
    await post("203.0.113.50");
    expect((await post("203.0.113.50")).status).toBe(429);
    for (const path of [
      "/health/live", "/health/ready", "/about", "/privacy", "/terms", "/.well-known/oauth-protected-resource/mcp",
    ]) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const response = await fetch(`${base}${path}`, { headers: { "x-forwarded-for": "203.0.113.50" } });
        expect(response.status).toBe(200);
        expect(response.headers.get("retry-after")).toBeNull();
        await response.arrayBuffer();
      }
    }
  });
});
