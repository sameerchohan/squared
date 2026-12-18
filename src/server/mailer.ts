/**
 * Outbound email.
 *
 * Squared sends exactly one transactional message — a password reset link —
 * so this is a single function over Resend's REST API rather than an SDK, a
 * template engine, and a queue. There is no new dependency: it is one fetch.
 *
 * When RESEND_API_KEY or EMAIL_FROM is unset the link is written to the
 * server log instead. That is what keeps the flow usable in local
 * development and on preview deployments, where no sending domain is
 * verified and a hard failure would make the feature untestable. It is a
 * visible degradation, logged as a warning, not a silent one.
 */

const RESEND_ENDPOINT = "https://api.resend.com/emails";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function resetEmailBody(name: string, link: string) {
  const safeName = escapeHtml(name);
  const safeLink = escapeHtml(link);

  const text = [
    `Hi ${name},`,
    "",
    "Someone asked to reset the password on your Squared account. Open this link to choose a new one:",
    "",
    link,
    "",
    "The link works once and expires in an hour. If this wasn't you, ignore this email — your password stays as it is.",
  ].join("\n");

  // Deliberately plain: inline styles only, a real <a> rather than a styled
  // button, and no images. Mail clients strip stylesheets, and a reset link
  // that renders as an unstyled paragraph still works.
  const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:15px;line-height:1.6;color:#1c1a17">
  <p>Hi ${safeName},</p>
  <p>Someone asked to reset the password on your Squared account. Choose a new one here:</p>
  <p><a href="${safeLink}" style="color:#1b4d3e;font-weight:600">Reset your password</a></p>
  <p style="color:#6e6862;font-size:13px">The link works once and expires in an hour. If this wasn't you, ignore this email — your password stays as it is.</p>
</div>`;

  return { text, html };
}

/**
 * Sends one message through Resend, or, when it isn't configured, logs that
 * it would have. `logLabel` is what appears in that log line: callers pass
 * something like "payment-claim settlement=<id>", never an address, a name or
 * a payment handle.
 */
async function sendEmail(params: {
  to: string;
  subject: string;
  text: string;
  html: string;
  logLabel: string;
}): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;

  if (!apiKey || !from) {
    console.warn(`[mailer] RESEND_API_KEY/EMAIL_FROM not set — not sending ${params.logLabel}`);
    return;
  }

  const response = await fetch(RESEND_ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: params.to,
      subject: params.subject,
      text: params.text,
      html: params.html,
    }),
  });

  if (!response.ok) {
    // The body carries Resend's reason (unverified domain, bad key). It is
    // logged by the caller and never returned to the browser.
    throw new Error(
      `Resend rejected the message (${response.status}): ${await response.text()}`
    );
  }
}

export async function sendPasswordResetEmail(params: {
  to: string;
  name: string;
  link: string;
}): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;

  // Locally, the link in the log is the whole point: it's how the reset flow
  // is walked through without a sending domain. Only this message logs its
  // contents.
  if (!apiKey || !from) {
    console.warn(
      `[mailer] RESEND_API_KEY/EMAIL_FROM not set — not sending mail. ` +
        `Password reset link for ${params.to}: ${params.link}`
    );
    return;
  }

  const { text, html } = resetEmailBody(params.name, params.link);
  await sendEmail({
    to: params.to,
    subject: "Reset your Squared password",
    text,
    html,
    logLabel: "password-reset",
  });
}

function plainEmail(paragraphs: string[], link: { href: string; label: string }) {
  const text = [...paragraphs, "", link.href].join("\n\n");
  const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:15px;line-height:1.6;color:#1c1a17">
  ${paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("\n  ")}
  <p><a href="${escapeHtml(link.href)}" style="color:#1b4d3e;font-weight:600">${escapeHtml(link.label)}</a></p>
</div>`;
  return { text, html };
}

/** To the payee: someone says they've paid you through an app. */
export async function sendPaymentClaimEmail(params: {
  to: string;
  payeeName: string;
  payerName: string;
  amount: string;
  appName: string;
  groupName: string;
  groupUrl: string;
  settlementId: string;
}): Promise<void> {
  const { text, html } = plainEmail(
    [
      `Hi ${params.payeeName},`,
      `${params.payerName} says they sent you ${params.amount} on ${params.appName} for ${params.groupName}.`,
      `Once you see it in ${params.appName}, tap Got it in Squared so it counts as paid. If it never arrives, tap Didn't get it and the debt goes back to how it was.`,
    ],
    { href: params.groupUrl, label: `Confirm in Squared` }
  );
  await sendEmail({
    to: params.to,
    subject: `${params.payerName} sent you ${params.amount} on ${params.appName}: confirm in Squared`,
    text,
    html,
    logLabel: `payment-claim settlement=${params.settlementId}`,
  });
}

/** To the payer: the payee says the money didn't arrive. */
export async function sendPaymentDeclinedEmail(params: {
  to: string;
  payerName: string;
  payeeName: string;
  amount: string;
  appName: string;
  groupName: string;
  groupUrl: string;
  reason: string | null;
  settlementId: string;
}): Promise<void> {
  const { text, html } = plainEmail(
    [
      `Hi ${params.payerName},`,
      `${params.payeeName} says your ${params.amount} payment on ${params.appName} for ${params.groupName} didn't reach them.`,
      ...(params.reason ? [`Their note: "${params.reason}"`] : []),
      `The debt is open again in Squared. Check ${params.appName} for what happened, then pay again from the group.`,
    ],
    { href: params.groupUrl, label: "Open the group" }
  );
  await sendEmail({
    to: params.to,
    subject: `${params.payeeName} didn't get your ${params.amount} payment`,
    text,
    html,
    logLabel: `payment-declined settlement=${params.settlementId}`,
  });
}

/** To someone with no way to get paid: a member who owes them wants to pay. */
export async function sendHandleReminderEmail(params: {
  to: string;
  recipientName: string;
  payerName: string;
  groupName: string;
  accountUrl: string;
  logLabel: string;
}): Promise<void> {
  const { text, html } = plainEmail(
    [
      `Hi ${params.recipientName},`,
      `${params.payerName} wants to pay you back in ${params.groupName}, but you haven't added a way to get paid yet.`,
      "Add your Venmo, Cash App or Zelle in Squared. Only people in your groups see it, and only when they're paying you.",
    ],
    { href: params.accountUrl, label: "Add how you get paid" }
  );
  await sendEmail({
    to: params.to,
    subject: `${params.payerName} wants to pay you: add how you get paid`,
    text,
    html,
    logLabel: params.logLabel,
  });
}

/** To a payee who still hasn't confirmed a payment, once, after a few days. */
export async function sendConfirmReminderEmail(params: {
  to: string;
  payeeName: string;
  payerName: string;
  amount: string;
  appName: string;
  groupName: string;
  groupUrl: string;
  settlementId: string;
}): Promise<void> {
  const { text, html } = plainEmail(
    [
      `Hi ${params.payeeName},`,
      `A few days ago ${params.payerName} said they sent you ${params.amount} on ${params.appName} for ${params.groupName}. It's still waiting for you.`,
      `If it's in your ${params.appName}, tap Got it. If it never arrived, tap Didn't get it so they know.`,
    ],
    { href: params.groupUrl, label: "Confirm in Squared" }
  );
  await sendEmail({
    to: params.to,
    subject: `Did ${params.payerName}'s ${params.amount} arrive?`,
    text,
    html,
    logLabel: `confirm-reminder settlement=${params.settlementId}`,
  });
}

/** Confirms the address on an account. Once per account, ever. */
export async function sendVerificationEmail(params: { to: string; name: string; link: string; userId: string }): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  // Without a mail provider the link is the only way to finish, so it's
  // logged, but never on prod, where the provider is configured and a token
  // in a log line would be a credential sitting somewhere it shouldn't.
  if ((!apiKey || !from) && process.env.APP_ENV !== "prod") {
    console.warn(`[mailer] not configured; verification link for user ${params.userId}: ${params.link}`);
    return;
  }
  const { text, html } = plainEmail(
    [
      `Hi ${params.name},`,
      "Confirm this is your email address so your Squared account is fully set up. You only need to do this once.",
      "The link works for 24 hours. If you didn't create a Squared account, ignore this email.",
    ],
    { href: params.link, label: "Confirm my email" }
  );
  await sendEmail({ to: params.to, subject: "Confirm your email for Squared", text, html, logLabel: `verify-email user=${params.userId}` });
}
