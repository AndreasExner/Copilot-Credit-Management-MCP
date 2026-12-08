import { z } from "zod";
import { ServiceError } from "../errors.js";
import { readPageUrl } from "./client.js";
import { resourceId, selectSchema } from "./contracts.js";

export type Clock = () => number;
export const userDataScope = "CopilotCostManagement-UserData.Read.All";
export const reportsScope = "CopilotCostManagement-Reports.Read.All";
const reportsPath = "/beta/copilot/costManagement/usageReports";
const dayMilliseconds = 24 * 60 * 60 * 1000;
const ticksPerMillisecond = 10000n;
const guid = z.string().uuid();

export const dimensions = {
  user: { collection: "userUsageRecords", key: "userId", scope: userDataScope, id: guid },
  group: { collection: "groupUsageRecords", key: "groupId", scope: userDataScope, id: guid },
  service: { collection: "serviceUsageRecords", key: "serviceId", scope: reportsScope, id: resourceId },
} as const;
export type Dimension = keyof typeof dimensions;
export const dimensionSchema = z.enum(["user", "group", "service"]);
export const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");
export const monthSchema = z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/, "Use YYYY-MM.");
export const timestampSchema = z.string().max(40);
export const usageSelect = selectSchema;
export const orderbySchema = z.enum(["consumedQuantity asc", "consumedQuantity desc"]);
export const expandSchema = z.enum(["services", "sessions", "services,sessions"]);

function invalid(code: string, message: string): never {
  throw new ServiceError(code, message, 400);
}

function dayStart(text: string): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const value = Date.UTC(year, month - 1, day);
  const date = new Date(value);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? value : undefined;
}

function isoDay(value: number): string {
  return new Date(value).toISOString().slice(0, 10);
}

/** Validates one completed UTC day exactly as the daily usage reports require. */
export function validateUsageDay(startDate: string, endDate: string, now: number): void {
  const start = dayStart(startDate);
  const end = dayStart(endDate);
  const lastCompletedDay = isoDay(Math.floor(now / dayMilliseconds) * dayMilliseconds - dayMilliseconds);
  if (start === undefined || end === undefined) {
    invalid("invalid_usage_day", "startDate and endDate must be real calendar dates in YYYY-MM-DD format (UTC).");
  }
  if (end - start !== dayMilliseconds) {
    invalid("invalid_usage_day", "endDate must be exactly startDate plus one day; multi-day ranges are rejected, not clamped.");
  }
  if (end > now) {
    invalid("invalid_usage_day", `The UTC day ${startDate} is not completed yet. The latest completed UTC day is ${lastCompletedDay}.`);
  }
}

const timestampPattern = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d{1,7}))?Z$/;

function ticks(text: string): bigint {
  const match = timestampPattern.exec(text);
  const date = match ? dayStart(match[1]!) : undefined;
  if (!match || date === undefined) {
    invalid("invalid_time_window", "Timestamps must be UTC ISO 8601 values ending in Z with at most seven fractional digits.");
  }
  const milliseconds = date + (Number(match[2]) * 3600 + Number(match[3]) * 60 + Number(match[4])) * 1000;
  return BigInt(milliseconds) * ticksPerMillisecond + BigInt((match[5] ?? "").padEnd(7, "0"));
}

/** Validates the raw-usage window limits before dispatching to Graph. */
export function validateUsageWindow(startDateTime: string, endDateTime: string, now: number): void {
  const start = ticks(startDateTime);
  const end = ticks(endDateTime);
  const startDay = new Date(Number(start / ticksPerMillisecond));
  const nextMonth = BigInt(Date.UTC(startDay.getUTCFullYear(), startDay.getUTCMonth() + 1, 1)) * ticksPerMillisecond;
  if (start >= end) invalid("invalid_time_window", "startDateTime must be earlier than endDateTime.");
  if (end > BigInt(now) * ticksPerMillisecond) {
    invalid("invalid_time_window", `endDateTime must not be later than the current time (${new Date(now).toISOString()}).`);
  }
  if (end - start > BigInt(dayMilliseconds) * ticksPerMillisecond) {
    invalid("invalid_time_window", "The window can be at most 24 hours long.");
  }
  if (end > nextMonth) {
    invalid("invalid_time_window", "The window must not cross a UTC calendar-month boundary; an end of 00:00:00Z on the first day of the next month is allowed.");
  }
}

function build(path: string, parameters: Record<string, string | number | boolean | string[] | undefined>): string {
  const url = new URL(`https://graph.microsoft.com${path}`);
  for (const [key, value] of Object.entries(parameters)) {
    if (value !== undefined) url.searchParams.set(key, Array.isArray(value) ? value.join(",") : String(value));
  }
  return url.toString();
}

function continuation(path: string, nextLink: string, query: Record<string, unknown>): string {
  if (Object.values(query).some((value) => value !== undefined)) {
    throw new ServiceError("invalid_query", "Do not combine nextLink with initial query options.", 400);
  }
  return readPageUrl(path, nextLink, false);
}

export interface UsageListInput {
  dimension: Dimension;
  startDate?: string | undefined;
  endDate?: string | undefined;
  top?: number | undefined;
  orderby?: string | undefined;
  id?: string | undefined;
  count?: boolean | undefined;
  select?: string[] | undefined;
  nextLink?: string | undefined;
}

export function usageListRequest(input: UsageListInput, now: number): { url: string; scope: string } {
  const { dimension, nextLink, ...query } = input;
  const definition = dimensions[dimension];
  const path = `${reportsPath}/${definition.collection}`;
  if (nextLink) {
    return { url: continuation(path, nextLink, query), scope: definition.scope };
  }
  if (!query.startDate || !query.endDate) {
    invalid("invalid_parameters", "startDate and endDate are required unless nextLink continues a previous page.");
  }
  validateUsageDay(query.startDate, query.endDate, now);
  const id = query.id === undefined ? undefined : definition.id.parse(query.id);
  return {
    scope: definition.scope,
    url: build(path, {
      startDate: query.startDate, endDate: query.endDate,
      $top: query.top, $orderby: query.orderby, $count: query.count, $select: query.select,
      $filter: id === undefined ? undefined : `${definition.key} eq '${id.replace(/'/g, "''")}'`,
    }),
  };
}

export function usageRecordRequest(
  input: { dimension: Dimension; id: string; startDate: string; endDate: string; select?: string[] | undefined },
  now: number,
): { url: string; scope: string } {
  const definition = dimensions[input.dimension];
  validateUsageDay(input.startDate, input.endDate, now);
  const id = definition.id.parse(input.id);
  return {
    scope: definition.scope,
    url: build(`${reportsPath}/${definition.collection}/${encodeURIComponent(id)}`,
      { startDate: input.startDate, endDate: input.endDate, $select: input.select }),
  };
}

export function fundingRequest(
  input: { month: string; orderby?: string | undefined; count?: boolean | undefined; select?: string[] | undefined },
): { url: string; scope: string } {
  return {
    scope: reportsScope,
    url: build(`${reportsPath}/fundingUsageRecords`,
      { month: input.month, $orderby: input.orderby, $count: input.count, $select: input.select }),
  };
}

export interface DetailInput {
  userId: string;
  startDateTime: string;
  endDateTime: string;
}

function detailPath(userId: string): string {
  return `${reportsPath}/userUsageDetails/${guid.parse(userId)}`;
}

export function userDetailRequest(
  input: DetailInput & { expand?: string | undefined; select?: string[] | undefined }, now: number,
): { url: string; scope: string } {
  validateUsageWindow(input.startDateTime, input.endDateTime, now);
  return {
    scope: userDataScope,
    url: build(detailPath(input.userId), {
      startDateTime: input.startDateTime, endDateTime: input.endDateTime,
      $expand: input.expand, $select: input.select,
    }),
  };
}

export function userServicesRequest(
  input: DetailInput & { select?: string[] | undefined }, now: number,
): { url: string; scope: string } {
  validateUsageWindow(input.startDateTime, input.endDateTime, now);
  return {
    scope: userDataScope,
    url: build(`${detailPath(input.userId)}/services`,
      { startDateTime: input.startDateTime, endDateTime: input.endDateTime, $select: input.select }),
  };
}

export function userSessionsRequest(
  input: { userId: string; startDateTime?: string | undefined; endDateTime?: string | undefined;
    top?: number | undefined; select?: string[] | undefined; nextLink?: string | undefined },
  now: number,
): { url: string; scope: string } {
  const { userId, nextLink, ...query } = input;
  const path = `${detailPath(userId)}/sessions`;
  if (nextLink) return { url: continuation(path, nextLink, query), scope: userDataScope };
  if (!query.startDateTime || !query.endDateTime) {
    invalid("invalid_parameters", "startDateTime and endDateTime are required unless nextLink continues a previous page.");
  }
  validateUsageWindow(query.startDateTime, query.endDateTime, now);
  return {
    scope: userDataScope,
    url: build(path, {
      startDateTime: query.startDateTime, endDateTime: query.endDateTime, $top: query.top, $select: query.select,
    }),
  };
}
