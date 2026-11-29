type ApiEnvelope<T> = {
  data?: T;
  error?: { code?: string; message?: string };
  requestId?: string;
};

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId?: string;
  readonly retryAfterSeconds?: number;

  constructor({
    status,
    code,
    message,
    requestId,
    retryAfterSeconds,
  }: {
    status: number;
    code: string;
    message: string;
    requestId?: string;
    retryAfterSeconds?: number;
  }) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function retryAfterSeconds(response: Response): number | undefined {
  const value = response.headers.get("Retry-After");
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number(value);
  const date = Date.parse(value);
  return Number.isFinite(date)
    ? Math.max(0, Math.ceil((date - Date.now()) / 1000))
    : undefined;
}

export async function readData<T>(response: Response): Promise<T> {
  if (response.status === 204) return undefined as T;

  let body: ApiEnvelope<T> | null = null;
  try {
    body = (await response.json()) as ApiEnvelope<T>;
  } catch {
    body = null;
  }

  if (!response.ok) {
    throw new ApiError({
      status: response.status,
      code: body?.error?.code ?? "HTTP_ERROR",
      message: body?.error?.message ?? "The request could not be completed.",
      requestId: body?.requestId,
      retryAfterSeconds: retryAfterSeconds(response),
    });
  }

  if (!body || body.data === undefined) {
    throw new ApiError({
      status: response.status,
      code: "INVALID_RESPONSE",
      message: "The service returned an unexpected response.",
      requestId: body?.requestId,
    });
  }

  return body.data;
}

export async function apiRequest<T>(
  path: string,
  init: RequestInit = {},
  options: { csrf?: boolean } = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (options.csrf) headers.set("X-CSRF-Token", await getCsrfToken());

  const response = await fetch(path, {
    ...init,
    credentials: "include",
    headers,
  });
  return readData<T>(response);
}

export async function getCsrfToken(): Promise<string> {
  const data = await apiRequest<{ csrfToken?: string }>("/api/v1/auth/csrf");
  if (typeof data.csrfToken !== "string" || !data.csrfToken) {
    throw new ApiError({
      status: 503,
      code: "INVALID_RESPONSE",
      message: "The security token could not be refreshed.",
    });
  }
  return data.csrfToken;
}

export function apiErrorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof ApiError) {
    if (cause.status === 409)
      return "This ticket changed. Refresh it before trying again.";
    if (cause.status === 422) return "Check the information and try again.";
    if (cause.status === 429) return "Too many requests. Wait a moment and try again.";
    if ([502, 503, 504].includes(cause.status))
      return "FixIt is temporarily unavailable. Your change was not confirmed; refresh the ticket or request list before trying again.";
    return cause.message;
  }
  if (cause instanceof TypeError)
    return "Could not reach FixIt. Your change was not confirmed; check your connection and refresh the ticket or request list before trying again.";
  return cause instanceof Error ? cause.message : fallback;
}
