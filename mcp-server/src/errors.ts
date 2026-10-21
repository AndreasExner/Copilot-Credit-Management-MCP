export class ServiceError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 500,
    readonly retryAfterSeconds?: number,
    readonly upstreamRequestId?: string,
    readonly innerError?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ServiceError";
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      status: this.status,
      ...(this.retryAfterSeconds !== undefined
        ? { retryAfterSeconds: this.retryAfterSeconds }
        : {}),
      ...(this.upstreamRequestId ? { requestId: this.upstreamRequestId } : {}),
      ...(this.innerError ? { innerError: this.innerError } : {}),
    };
  }
}

export function safeError(error: unknown): ServiceError {
  if (error instanceof ServiceError) return error;
  if (error instanceof ZodError) return new ServiceError("invalid_parameters", "Parameters do not match the documented operation contract.", 400);
  return new ServiceError("internal_error", "The request failed. Use its correlation ID for support.");
}
import { ZodError } from "zod";
