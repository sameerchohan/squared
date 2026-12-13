// Minimal fetch wrapper for the browser side: JSON in/out, throws the API's
// error message, and signals 401 distinctly so pages can redirect to /login.
// A FormData body is passed through untouched, so the browser can set its own
// multipart boundary; anything else is sent as JSON.

export class UnauthorizedError extends Error {}

/**
 * A refusal from the API. Still an Error with the API's message, so existing
 * `e instanceof Error ? e.message : …` handling is unchanged; `details`
 * carries anything else the response said, such as the id of a payment that
 * already exists.
 */
export class RequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly details: Record<string, unknown>
  ) {
    super(message);
  }
}

export async function api<T>(
  path: string,
  options?: { method?: string; body?: unknown }
): Promise<T> {
  const sendingForm = options?.body instanceof FormData;
  const res = await fetch(path, {
    method: options?.method ?? "GET",
    headers:
      options?.body !== undefined && !sendingForm
        ? { "Content-Type": "application/json" }
        : undefined,
    body:
      options?.body === undefined
        ? undefined
        : sendingForm
          ? (options.body as FormData)
          : JSON.stringify(options.body),
  });

  const data = (await res.json().catch(() => ({}))) as { error?: string } & Record<string, unknown>;
  if (res.status === 401) {
    throw new UnauthorizedError(data.error ?? "Not signed in");
  }
  if (!res.ok) {
    const { error, ...details } = data;
    throw new RequestError(error ?? `Request failed (${res.status})`, res.status, details);
  }
  return data as T;
}
