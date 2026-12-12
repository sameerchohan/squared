# Decision record

Why this project is built the way it is, including the options rejected. Written as the decisions were made, not reconstructed afterward.

---

## Data and money

### Money is integer cents everywhere
No float ever touches a monetary value. Splitting $100 three ways cannot be done exactly in cents, so [`splits.ts`](../src/lib/splits.ts) uses largest-remainder apportionment: floor every share, then distribute leftover cents to the largest truncated remainders. Percentages convert to integer basis points *before* any arithmetic.

**Rejected:** decimal/numeric column types. They solve storage but not the apportionment problem, and they invite float arithmetic in application code.

### The database enforces the invariants, not just the app
`CHECK` constraints on amount signs and every enum-shaped column; `UNIQUE` on all Stripe object ids. If the application logic above it ever fails, the database still refuses a double-recorded charge or a negative expense.

### A group's settle-up options are two columns, not a list
A group stores `manual_settlement_mode` (`none`, `trust` or `payment_app`) and `ach_enabled`, not an array of chosen options. The invalid combinations then can't be written at all: Trust and Payment app together has no column value, and "nothing" is refused by `CHECK (manual_settlement_mode <> 'none' OR ach_enabled)`. Every group that existed before gets the defaults, `trust` and `false`, which is exactly what those groups could already do without Stripe.

**Rejected:** a `text[]` of options with a check over its contents. It can express the same rules, but only by listing every forbidden combination, and the next option added would have to be checked against all of them.

### Payment apps are confirmed by the payee, Trust by the payer, and a group picks one
Squared can't see a Venmo, Cash App or Zelle payment; none of them has a public API for it. So someone has to vouch for it. With Trust, the payer marks it paid and it counts immediately (stored as `method = 'cash'`, its original name, so history and the old code keep working). With Payment app, the payer says it's sent and it only becomes `succeeded` when the payee taps "Got it". The person who'd be out of pocket if it never arrived is the one who confirms.

A group can't have both, because then the same payment has two possible answers to "who says this happened", and a payer could pick whichever skips the other person. ACH sits alongside either, because Stripe confirms it, not a member.

### A payment awaiting confirmation holds the debt, and only one per pair
`awaiting_confirmation` counts against the balance the moment the payer says it's sent, as a pending Stripe payment already did. Otherwise the payer would still see the debt and could pay it twice before the payee checks Venmo. If the payee declines, or the payer cancels, the settlement moves to a released status and the debt comes back.

Which statuses count is defined once (`RELEASED_SETTLEMENT_STATUSES` and `COUNTING_SETTLEMENT_STATUSES` in [`settlement-rules.ts`](../src/lib/settlement-rules.ts)), with a test that fails if a new status isn't placed in exactly one list, and one Drizzle filter that every balance query uses.

A partial unique index allows one open claim per payer, payee and group (`WHERE status = 'awaiting_confirmation'`). It keeps the payee's list of things to confirm short, stops a payer piling up claims, and, being in the database, holds under concurrent requests: a test opens two transactions and shows the second insert waits and is refused.

### Payment handles are visible only in context
Venmo usernames, cashtags, phone numbers and Zelle contacts are personal. They are never returned by a list or overview endpoint, not even a user's own, and are only meant to be sent to a member who is paying that person, for that payment. A test calls every read endpoint as payer, payee and outsider and searches the whole response for each handle value and field name, so a new field that leaks one fails however it's named.

The database checks each handle's format too, so a value written outside the API can't produce a broken or misleading payment link.

### `settlements.group_id` does not cascade
Every other foreign key cascades. This one deliberately does not: settlements are money-movement records and must survive an attempt to delete their group. The consequence is that a group with payment history cannot be hard-deleted, which is the correct outcome.

---

## Payments

### Real settlements hand off to licensed apps; Stripe stays in test mode on dev
Moving money from one friend to another is peer-to-peer money transmission. It is on Stripe's restricted-businesses list, and doing it for real needs money transmitter licensing this project does not have. So Squared does what Splitwise does in the US: it records the debt and hands the payment off to an app that is licensed to move it (Venmo, Cash App, Zelle), or takes the payer's word that it was paid.

The Stripe Connect flow stays, on the dev deployment only and in test mode only, because it is the part that shows the payment engineering: destination charges, asynchronous webhooks, idempotency. Prod has `STRIPE_PAYMENTS_ENABLED` unset and no Stripe keys, every Stripe path checks that one flag (`src/server/features.ts`), and the webhook route answers 404.

**Rejected:** keeping Stripe on prod in test mode. A test-mode checkout on the real app invites someone to think they paid a friend.

### Dev and prod share one Stripe test account, for now
Dev uses the same test-mode account as prod rather than its own sandbox. Every endpoint in an account receives every event, so prod's webhook will also see dev's test events. That is harmless: the handlers find rows by Checkout session or connected-account id, dev's ids match nothing in prod's database, and the event is recorded and ignored. Prod's Stripe keys and endpoints are removed when settlement modes reach prod, after which dev is the only consumer.

**Rejected:** a separate sandbox now. It isolates logs cleanly but means another set of keys and endpoints to manage, for an overlap that ends in one release.

### `sk_live_` is refused in code, everywhere
`getStripe()` throws on a key starting `sk_live_` or `rk_live_`, in every environment, not just dev. The rule above is a policy, and a policy kept only in a checklist fails the first time someone pastes the wrong key into the right field. In code it can't be skipped, and a unit test keeps it there.

### Destination charges, not direct charges
The payer's PaymentIntent is created on the platform account with `transfer_data.destination` routing funds to the recipient's connected account. The platform is merchant of record: it appears on receipts and owns refunds and disputes.

**Rejected:** direct charges, where the charge is created *on* the connected account. That is the Shopify model — independent merchants running storefronts. Squared's users are friends repaying each other, not sellers.

### Express accounts, not Custom
Stripe owns identity verification, the onboarding form, and the account-management dashboard.

**Confirmed the hard way:** an attempt to set `individual` and `external_account` on an Express account is refused — *"this application does not have the required permissions."* That refusal is the feature. Custom accounts would move KYC and its compliance surface onto this project.

### Accounts v1, not the v2 preview
Stripe now steers new Connect integrations to `POST /v2/core/accounts`. Probing the API showed it only accepts requests carrying `Stripe-Version: 2026-07-29.preview` — **v2 Accounts is still a preview feature.**

Staying on stable v1 (via the Accounts v1 support setting) because preview APIs change without notice, and the webhook idempotency and onboarding state machine — the most carefully tested parts of this project — are built on v1's event model. Rebuilding proven logic against an API that can shift underneath it is the wrong trade for something meant to keep working.

### The platform absorbs Stripe's fee
No `application_fee_amount` is set, so the recipient receives the full amount and the platform pays ~2.9% + 30¢. Deliberate for a portfolio project with no real settlements. For anything real, a payer-side surcharge is the option that preserves the app's core invariant — *you're owed $50, you get $50* — where `on_behalf_of` would quietly break it.

### A payment made outside the app is recorded, not simulated
Settling only through Stripe is correct for a product that moves money, and wrong for the case where the money already moved: friends who paid each other in cash have a real, settled debt the app would otherwise keep insisting is open.

`settlements.method` distinguishes the two. A `stripe` settlement is created `pending` and only a webhook promotes it; a `cash` settlement is written `succeeded` on the payer's word, skips the Connect onboarding gate entirely, and is labelled as paid outside Squared everywhere it is shown. Both run through the same advisory-locked balance validation, so neither can settle a debt that is not owed or overpay one that is.

**Rejected:** a boolean `is_cash` column, and inferring the distinction from a null checkout session id. The first cannot grow a third method; the second makes an absence carry meaning, which is how a nullable column becomes a bug.

### Stripe is called outside the database transaction
Settlement validation and insertion happen inside one advisory-locked transaction; the Checkout session is created after it commits. Holding a transaction and a lock open across a third party's network latency is how a payment provider's slow day becomes your outage.

The cost is a window where the row exists but the charge does not, so a Stripe failure marks the settlement `failed` — which returns the debt to the group's balances rather than freezing it behind a pending row no webhook will ever resolve.

---

## Correctness

### Recording a webhook event and handling it share one transaction
The naive implementation records the event id, then runs the handler. When the handler fails, Stripe's retry finds the id already recorded and skips it — the event is silently, permanently dropped. In a payments system that is a settlement stuck in `pending` forever.

Both happen in one transaction, so a failed handler rolls back the ledger row along with everything else and the retry genuinely reprocesses. See [the README](../README.md#1-processing-every-webhook-exactly-once).

### Greedy debt simplification, with its limits stated
Net every position, then repeatedly match the largest debtor with the largest creditor. At most *n − 1* transfers instead of the pairwise tangle.

Minimizing transfer count in the general case is NP-hard — it is the partition problem in disguise. For real group sizes (under twenty) greedy is the right trade: predictable, fast, and explainable to a user who wants to know why they are paying the person they are.

### Concurrent settlement of the same debt
Balance validation reads state and then writes, which is a race: two tabs could each read "you owe $50" and both create a $50 settlement. Settlement creation recomputes balances *inside* the transaction that inserts, serialized per group by `pg_advisory_xact_lock(hashtext(group_id))`, and caps the amount at `min(payer debt, recipient credit)` to preserve the zero-sum invariant.

### Only the payer can edit or delete an expense
Letting any member delete would mean a debtor could quietly erase what they owe. Tying the record to whoever actually spent the money keeps the ledger honest.

### Members carrying a balance cannot be removed
Removing a debtor would destroy the record of what they owe; removing a creditor would destroy what the group owes them. A member with a payment-app settlement still awaiting confirmation, as payer or payee, can't leave or be removed either: their balance reads zero, but nobody has confirmed the money arrived, and removing them would leave a claim no one could resolve. The check and the delete run under the same per-group advisory lock as settlement creation, so a payment can't be recorded in between. A member who paid for any expense also cannot be removed, because `expenses.paid_by` has no cascade and the reference would be orphaned. The rule lives in a [pure module](../src/lib/membership-rules.ts) with its own tests, and the route calls that module — a tested rule that production does not use proves nothing.

---

## Infrastructure

### The NAT gateway is a variable, not a default
A NAT gateway costs ~$32/month and buys network *topology*, not access control — the tasks' security group already admits nothing but the load balancer. `use_nat_gateway = false` runs tasks in public subnets with an outbound-only public IP; `true` moves them into private subnets. Both paths are in the code because the trade-off, not the default, is the point.

### The health check queries the database
`/api/health` runs `SELECT 1`, so a task that cannot reach Postgres is replaced rather than serving errors that look healthy at the process level. Combined with the deployment circuit breaker, a broken revision rolls itself back.

### The connection pool is constructed lazily
`new Pool()` does not open sockets — pg connects on first query — so the module imports without credentials and `next build` and CI need no placeholder secrets. A missing `DATABASE_URL` surfaces through the health check, which is the right place for it.

### Dev has its own database, and only its branch migrates it
On Vercel every Preview deployment gets the project's general Preview variables, and those point at the production database. Dev is a Preview deployment of the `dev` branch with its own `DATABASE_URL` scoped to that branch, pointing at a Neon branch with no real user data.

The deploy script migrates production on production builds, and dev only on a Preview build of `dev` with `APP_ENV=dev`. It refuses a dev migration whose database host is production's (from `PROD_DATABASE_HOST`, or the Neon integration's own host variable), and refuses when it can't tell which host is production, because a missing branch-scoped variable would otherwise fall back to the production one silently.

**Rejected:** a second Vercel project for dev. It isolates the variables just as well, but a branch-scoped Preview keeps one project, one build configuration and one place to look.

### Preview deployments are public
Vercel puts preview deployments behind a Vercel login by default, and that covered dev's custom domain too. It is turned off: dev has to be reachable by test users who don't have Vercel accounts, by phones running the payment-app checks, and by Stripe's webhooks.

That is only safe because of the entry above. No preview has the production database URL or the production session secret, so the worst a public preview exposes is dev's seeded demo data.

**Rejected:** keeping the login and handing out bypass links. Every tester and every webhook would need the secret, and it would end up in URLs anyway.

### Migrations run as a separate one-off task
With several tasks starting at once, migrating at boot means every task races to apply the same DDL. As a distinct step the deploy fails loudly on a bad migration instead of half-migrating under load.

### CI authenticates to AWS with OIDC, not stored keys
GitHub Actions exchanges a short-lived, repo-scoped token for AWS credentials that expire in minutes. Nothing long-lived lives in the repository. The role is read-only and carries an explicit `Deny` on `secretsmanager:GetSecretValue` and `kms:Decrypt` — `ReadOnlyAccess` alone is broad enough to read secret *values*, which CI has no business doing.

### Bootstrap infrastructure has its own state
The OIDC provider and CI role live in `infra/bootstrap/` with a separate state key, because the application stack is disposable — stood up, captured, destroyed — and the role must survive that cycle.

### Deletion protection is a flag, defaulted off
Deletion protection, final snapshots, and secret recovery windows each block or outlive `terraform destroy`. A demo that is stood up and torn down the same day wants none of them; anything real wants all three. One flag controls all three, and the refusal to destroy a database holding payment records is the entire point of setting it `true`.

---

## Interface

### Warm neutrals, not gray
A pure-gray UI is the clearest sign nobody chose the colors. Deep pine carries the brand — the green of ledgers and banknotes — against warm paper, clay red, and ochre. Money direction is never signalled by color alone: every figure is paired with "owes" or "is owed" in text.

### Every form sets `noValidate`
The browser's native validation bubbles block submission *silently* and cannot be styled, which reads to a user as a dead button. All validation is the application's, and every message renders next to the field that caused it. This came directly out of [a real bug](ENGINEERING-LOG.md#1-the-add-expense-button-did-nothing).

### Theme tokens are declared once with `light-dark()`
A light block plus a duplicated dark block inside a media query always eventually drift apart. `color-scheme` decides which half resolves, which additionally makes native controls, scrollbars, and form widgets follow the theme for free.

### Controls are 16px, everywhere, without exception
iOS Safari zooms the page in when a focused input's text is under 16px, and does not zoom back out. The size lives in one shared `CONTROL_BASE` constant so no individual field can quietly reintroduce it. The two places that had overridden it to 14px and 15px were doing exactly that.

### Hover-revealed controls are revealed by default on touch
Edit and delete on an expense stay hidden until the row is hovered. A phone has no hover, which made the only way to fix a mistyped expense invisible on the device most likely to have mistyped it. The controls are visible by default and hidden only inside `@media (hover: hover)`, so the quiet desktop row survives without costing the phone its buttons.

### The theme control has three states
A binary switch silently overrides the operating system forever, with no way back to following it.
