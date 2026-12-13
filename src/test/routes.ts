/**
 * Calls a route handler the way Next would, as a given user. The session
 * module must be mocked in the test file (vi.mock is hoisted per file); this
 * sets who that mock says is signed in.
 */
export const session = { userId: "" };

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

export async function call(
  handler: unknown,
  opts: {
    as: string;
    method?: string;
    params?: Record<string, string>;
    body?: unknown;
    query?: Record<string, string | number>;
  }
) {
  session.userId = opts.as;
  const url = new URL("http://test/api");
  for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, String(v));
  const req = new Request(url, {
    method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
    headers: opts.body === undefined ? {} : { "content-type": "application/json" },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const res = await (handler as Handler)(req, { params: Promise.resolve(opts.params ?? {}) });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text);
  } catch {
    // Not every response has a body worth parsing.
  }
  return { status: res.status, body: json, text };
}

/** Waits for work scheduled after the response (emails) to run. */
export async function flushAfterResponse() {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 10));
}
