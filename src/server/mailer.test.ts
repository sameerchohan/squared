import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendPaymentClaimEmail, sendPaymentDeclinedEmail } from "./mailer";

const claim = {
  to: "alex@example.com",
  payeeName: "Alex",
  payerName: `<img src=x onerror=alert(1)> "Blair"`,
  amount: "$20.00",
  appName: "Venmo",
  groupName: "Tom & Jerry's <trip>",
  groupUrl: "https://dev-squared.sameerchohan.com/groups/g1",
  settlementId: "s1",
};

describe("payment emails", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "Squared <no-reply@example.com>");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("escapes names and group names in the HTML, since members choose them", async () => {
    await sendPaymentClaimEmail(claim);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.html).not.toContain("<img");
    expect(body.html).toContain("&lt;img src=x onerror=alert(1)&gt; &quot;Blair&quot;");
    expect(body.html).toContain("Tom &amp; Jerry's &lt;trip&gt;");
    expect(body.to).toBe("alex@example.com");
    expect(body.subject).toBe(`${claim.payerName} sent you $20.00 on Venmo: confirm in Squared`);
    expect(body.text).toContain(claim.groupUrl);
  });

  it("includes the decline reason, escaped", async () => {
    await sendPaymentDeclinedEmail({
      to: "blair@example.com",
      payerName: "Blair",
      payeeName: "Alex",
      amount: "$20.00",
      appName: "Venmo",
      groupName: "Trip",
      groupUrl: "https://x/groups/g1",
      reason: "<b>not yet</b>",
      settlementId: "s1",
    });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.html).toContain("&lt;b&gt;not yet&lt;/b&gt;");
    expect(body.text).toContain(`Their note: "<b>not yet</b>"`);
  });

  it("leaves out the note when there's no reason", async () => {
    await sendPaymentDeclinedEmail({
      to: "b@example.com",
      payerName: "Blair",
      payeeName: "Alex",
      amount: "$1.00",
      appName: "Zelle",
      groupName: "Trip",
      groupUrl: "https://x",
      reason: null,
      settlementId: "s1",
    });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).text).not.toContain("Their note");
  });

  it("throws when Resend refuses, so the caller logs it", async () => {
    fetchMock.mockResolvedValue(new Response("domain not verified", { status: 403 }));
    await expect(sendPaymentClaimEmail(claim)).rejects.toThrow(/403/);
  });

  it("logs only the label, not the address, when mail isn't configured", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await sendPaymentClaimEmail(claim);
    expect(fetchMock).not.toHaveBeenCalled();
    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).toContain("payment-claim settlement=s1");
    expect(logged).not.toContain("alex@example.com");
    warn.mockRestore();
  });
});
