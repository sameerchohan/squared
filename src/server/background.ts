import { after } from "next/server";

/**
 * Runs `task` once the response has been sent, so a slow or failing side
 * effect (an email) never holds up or fails the request that caused it. On
 * Vercel, after() keeps the function alive until the task finishes.
 *
 * Failures are logged with the label only. Callers pass ids, never names,
 * emails or payment handles, so the log can't leak them.
 *
 * Outside a request (a test calling a route handler directly) after() throws;
 * the task then runs detached, which is what "after the response" means
 * there anyway.
 */
export function runAfterResponse(label: string, task: () => Promise<void>): void {
  const guarded = async () => {
    try {
      await task();
    } catch (error) {
      console.error(`[after-response] ${label} failed:`, error instanceof Error ? error.message : error);
    }
  };
  try {
    after(guarded);
  } catch {
    void guarded();
  }
}
