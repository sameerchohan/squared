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

### Venmo links: the username link first, the phone scheme as a fallback
For a recipient with a Venmo username, the hand-off is `https://venmo.com/{username}?txn=pay&amount=…&note=…`. It's a universal link: on a phone with Venmo it opens the app, anywhere else it opens venmo.com, so one link works on every device.

Without a username but with a US phone number, it falls back to `venmo://paycharge?recipients={ten digits}…`. Venmo doesn't document phone numbers as recipients, so the option is marked best effort, the UI tells the payer to search by name if Venmo can't find the person, and it's only offered on touch devices, since an app scheme does nothing in a desktop browser. Cash App's link carries the amount but no note. Zelle has no link at all, because it lives inside each bank's app, so the payer gets the contact and amount to copy. The account email is never used as a Zelle fallback: Zelle works with whatever the person registered, which may not be the address they signed up with.

The note reads `Squared · {group}`, cut to 140 characters by code point so an emoji is never split, with control characters removed before encoding.

### A payment awaiting confirmation holds the debt, and only one per pair
`awaiting_confirmation` counts against the balance the moment the payer says it's sent, as a pending Stripe payment already did. Otherwise the payer would still see the debt and could pay it twice before the payee checks Venmo. If the payee declines, or the payer cancels, the settlement moves to a released status and the debt comes back.

Which statuses count is defined once (`RELEASED_SETTLEMENT_STATUSES` and `COUNTING_SETTLEMENT_STATUSES` in [`settlement-rules.ts`](../src/lib/settlement-rules.ts)), with a test that fails if a new status isn't placed in exactly one list, and one Drizzle filter that every balance query uses.

A partial unique index allows one open claim per payer, payee and group (`WHERE status = 'awaiting_confirmation'`). It keeps the payee's list of things to confirm short, stops a payer piling up claims, and, being in the database, holds under concurrent requests: a test opens two transactions and shows the second insert waits and is refused.

### Payment handles are visible only in context
Venmo usernames, cashtags, phone numbers and Zelle contacts are personal. They are never returned by a list or overview endpoint, not even a user's own, and are only sent to a member who is paying that person, for that payment: the pay dialog's options (`/pay-options`) and the hand-off answer only someone who owes the recipient, for at most what they owe, and the payee's Venmo request only exists for a real debt. Everywhere else a member's apps are yes/no flags (`availableApps`), computed in SQL so the handle never leaves the database. A test calls every read endpoint as payer, payee and outsider and searches the whole response for each handle value and field name, so a new field that leaks one fails however it's named.

The database checks each handle's format too, so a value written outside the API can't produce a broken or misleading payment link.

### Reminders: once a day per pair, and once per payment
Two kinds of email nudge people. "Remind them" asks a member with no way to get paid to add one; only someone who owes them can send it, and at most once a day per pair. The limit lives in a `handle_reminders` row updated by a single `INSERT … ON CONFLICT DO UPDATE … WHERE last_sent_at < now() - 1 day`, so it holds across every serverless instance and two simultaneous taps can't both send. The in-process rate limiter couldn't promise either.

The daily job (`/api/cron/confirm-reminders`, Vercel Cron) emails each payee once about a payment-app payment still unconfirmed after three days. It marks the payment `reminder_sent_at` in the same statement that selects it, before sending, with `FOR UPDATE SKIP LOCKED` so overlapping runs never pick the same row. A failed email isn't retried: a missed nudge costs less than a duplicate, and the payment is still on the payee's group page. The route needs `CRON_SECRET`, which Vercel sends as a bearer token; without it configured, it refuses to run rather than becoming an open endpoint that sends email. Vercel only runs crons on production deployments, so on dev it's exercised by calling the route with the dev secret.

### Email verification is a stateless link, asked for once
Every account confirms its email once. Sign-up sends the link after the response, and the dashboard keeps a notice, with a resend button limited to three sends per 15 minutes, until it's done. Like password resets, the token is a 24-hour JWT with no table behind it. Its signing key is derived from the server secret and the address being verified, so changing the account's email voids every outstanding link. Verifying is idempotent, so a link clicked twice, or opened by a mail scanner first, does no harm. The page checks the token on the server and redirects to itself without it, so the token doesn't linger in the address bar or history.

Where no mail provider is configured (local runs, and dev), the link is logged so the flow can still be finished; on prod it never is.

### Friends come from sharing a group, and a pair is stored once
A friendship is one row per pair with the lower user id first (`CHECK user_low_id < user_high_id`), so the same two people can't be friends twice in different orders. Being active members of the same group makes two people friends automatically (`source = 'shared_group'`, always accepted); a friend request is the other way in (`source = 'request'`, pending until accepted). A migration backfilled friendships for everyone already sharing a live group, idempotently, so quick add is useful from the first day. Hiding a friend from suggestions is a per-person preference in its own table, so it's one-sided and the friend never learns of it. Blocks are silent.

### Invitations are in-app, and links join without approval
Invites are never emailed (Sameer's call): an invited friend sees it in the app, and an invite typed as an email shows only to someone with a verified account at that address. One pending invite per group and address is a partial unique index, and "expired" (after 14 days) is read from `expires_at` rather than written by a job. An expense share held for an invitee points at its invitation; it counts while the invite is pending or accepted, and stops counting if it's declined, canceled or expires, so the payer covers it and the expense is flagged for a re-split rather than leaving a debt with someone who never joined.

A group's shareable link joins whoever opens it while signed in, with no approval step: having the link is the consent. It still expires (7 days by default; 24 hours or 30 days by choice), has a use limit (25 by default, at most 50), and can be reset, which revokes it immediately. Any member can show and share the link; only the creator can change or reset it.

The code is 24 random bytes. Lookups use its SHA-256. So that any member can show the current link again, the code is also stored encrypted (AES-256-GCM, key derived from the server secret), so a copy of the database alone can't produce a working link. Every unusable link (unknown, expired, used up, reset, or for an archived or deleted group) gets the same 404 and message, so a code can't be probed for which of those it is. The use count is incremented under a row lock, so simultaneous joins can't push a link past its limit.

**The trade-off of joining without a tap.** Joining is a POST made by the join page after it loads, never a side effect of fetching the URL, and the app can't be framed. But a page anywhere can still navigate a signed-in person to a link it holds, and they'll join that group. The person who could do that is someone with the group's own link, the group is named on arrival, and leaving costs nothing at a zero balance; that was judged acceptable for the speed of one tap in a group chat. If it ever isn't, a "Join" button on the same page closes it.

### Link previews say what a link is, and fetching one does nothing
When a Squared link is pasted into iMessage, Slack or WhatsApp, the app fetches the page and shows its Open Graph title, description and image. An invite link previews as "Alex R. invited you to Cabo 2027", with a card naming the group and the inviter's first name and initial. That's exactly what the join page shows anyone holding the link, so the preview reveals nothing new, and a dead link (expired, reset, used up, or for a closed group) previews as a plain "Squared invite" without saying why. Fetching the page or its image joins nobody and uses up nothing: joining is a POST the page's own script makes, and preview fetchers don't run it. Invite pages are marked `noindex`. Every other page shares one card for the app itself.

Cards are drawn on the server in the app's typeface, IBM Plex Sans (OFL), kept in `src/app/fonts` as TTF alongside the woff2 the pages use, because the image renderer can't read woff2. Emoji are left out of the image since the typeface has none. Group names past 44 characters are shortened with an ellipsis to fit. Chat apps cache a preview per URL, so a link already pasted before this change keeps its old preview there.

### Adding people sends invites, and no answer reveals who has an account
Adding someone to a group is an invite they accept; nobody is put in a group without saying yes (a link is the other way in, and opening it is the yes). The add-people sheet lists only the signed-in person's own friends, built from their own groups, so it can't be used to look anyone up. Ids sent to the invite endpoint that aren't the sender's accepted friends are ignored.

Every answer is counts only (`sent`, `alreadyInGroup`, `alreadyInvited`), the same for an address with an account and one without. An invite the recipient wouldn't take from the sender (they've blocked them, or only take invites from friends) is stored as `suppressed`: it's counted as sent, listed for the group as "Invited" and later "Didn't join" exactly like one that was ignored, and counted as "already invited" on a repeat, because answering "sent" a second time would itself reveal the block. A typed-address invite is never tied to an account until it's accepted, so declining it doesn't put a name in the inviter's list, and a typed invitee is never offered in the split picker, which would confirm the account exists.

Only a friend invited by name can be put in an expense before joining, never as the payer or as someone covering another's share. If they decline or the invite lapses, the payer covers their part and the expense says so until someone re-splits it. If they come in later anyway (a link), every share they were put in counts again: a member's share always counts.

Declining from the dashboard hides the invite at once and sends the decline five seconds later, so Undo needs no server round trip and no "undecline" state. Leaving the page inside those five seconds sends it on the way out.

### Friends: requests by email, silent declines and blocks, and a list only you see
The Friends page lists the signed-in person's friends (anyone they share a group with, and anyone who accepted their request), what's waiting on them, and what they've sent. Every query is scoped to the session's own id, and ids in a URL that aren't theirs to act on get the same 404 as ids that don't exist.

A friend request is addressed to an email, in its own `friend_requests` table, not a pending row in `friendships`. That keeps a request to an address with an account indistinguishable from one without: the same `202 {ok:true}`, the same row in the sender's Sent list (shown by the address they typed, never by a name), and the same count toward the limits (20 an hour, 100 a day, counted from the database). It's shown only to someone who has verified that address, so an account registered with someone else's email can't see or accept it.

Silence is the rule. A decline reads "Sent" to the sender until the request lapses after 30 days, and asking again gets the same answer as a request still waiting. A request to someone who has blocked the sender is stored as `suppressed`, counted, and never shown. Two people who ask for each other become friends at once, but only if the sender has verified the address the other person asked for.

Removing a friend leaves shared groups and balances alone and tells no one; being in a new group together later makes them friends again, since they chose that group. Hiding keeps a friend out of Recent and the past-group defaults, privately. Blocking ends the friendship, withdraws the blocker's open requests and invites to that person, and quietly hides that person's requests and invites from the blocker (to them they still read as sent). Shared groups stay, because money in them still has to settle. Block can only be aimed at someone the blocker already knows of (a friend, a groupmate, or someone whose request is waiting), so the endpoint can't be used on arbitrary ids.

"Who can invite me" (anyone with my email, or only friends) is on the account page and saved the moment it's picked. Removing a friend, declining a request and canceling something sent each disappear at once and are sent five seconds later, with Undo, the same pattern as declining a group invite.

The header's Friends link carries a count of friend requests and group invites waiting, in its accessible name ("Friends, 2 waiting") as well as the badge. There is no resend: nothing is emailed, so a resend would show the same thing in the same place.

### A group always has an owner, and ownership can move
The owner (stored as `groups.created_by`, which now means "owner" rather than "who made it") renames the group, changes how it settles up, manages the invite link, removes members, and archives or deletes it. They can hand that to any current member. The owner can't leave a group with other people still in it without naming one of them to take over; the handover and the leaving happen in one transaction, under the same per-group lock as payments, so there's no moment with no owner. The last member can always leave once settled: the group is archived as they go, keeping its expenses attached to a group that still exists, and it no longer shows for anyone.

The existing leave rules still apply first: settled up, no payment waiting for confirmation, and (except for the last member) no expenses paid. User-facing messages say "owner" instead of "creator", since the two can now differ.

### Row actions live in a "…" menu, and the theme lives under the avatar
Each member and friend row ends in one "…" button that opens a menu of what you can do there: on a member, Make owner and Remove (for the owner) or Leave group (on your own row); on a friend, Start a group with them, Hide from suggestions, Remove friend and Block. Destructive items are red and sit last, and the ones that can't be undone still confirm. A row with nothing you can do has no button. The header keeps only Friends and the avatar; the avatar opens a profile menu with who's signed in, Account and payment details, the theme (Light, System, Dark) and Sign out, on phone and desktop alike. All of these use one `ActionMenu` with real menu semantics: arrows and Home/End move, Escape closes and returns focus, and choosing a theme keeps the menu open so the change can be seen.

Joining a group, by link (after signing in or up if need be) or by accepting an invite, lands on the group with a pop-up saying they've been added. It stays while hovered or focused, closes on its own after six seconds, and doesn't come back on reload.

### The person paid can record a payment made to them
"Record a payment made to me", at the bottom of Settle up, is for when someone paid another way and never marked it. The person who was paid picks who paid them and how much, and it counts at once (`method = 'received'`, `succeeded`), with no confirmation step, because the one saying the money arrived is the one it arrived to, and a record can only lower what they're owed. It works in every group, whatever its settle-up method, since the money moved outside the app anyway. The amount is capped at the smaller of what the payer owes and what the recorder is owed, checked under the same per-group lock as every other payment, so two recordings at once can't overpay. Invited people who haven't joined aren't offered. History reads "Paid outside Squared · Recorded by Alex". There's no undo yet: the dialog says exactly what it will record before it does.

### The logo, and where each version goes
The mark is a settled block with one square still to place: pine `#1b4d3e`, near-white `#f4faf7` and mint `#6bbfa2`, the brand's own colours, fixed rather than themed so it reads the same in light and dark. The tiled version is the app icon and appears on the light-surface pages (sign in, sign up, password reset, email verification, invite). On pine surfaces (the masthead and the link-preview cards) the tile is dropped, since a pine tile on pine vanishes. `src/app/icon.svg` is the favicon for modern browsers, `favicon.ico` (16, 32, 48) covers the rest, `apple-icon.png` (180, full-bleed, since iOS rounds the corners itself) is the home-screen icon, and the web manifest carries 192 and 512 icons plus a maskable 512 with the mark inside the safe zone. The PNGs and the .ico are rendered from the SVG, so they can't drift from it.

### Browser tests run on a phone and a desktop, in both themes
Every end-to-end test runs four times: a 375px phone and a desktop, each in light and dark. Two bugs in this project's history were invisible to unit tests and to a build: a dialog that opened off-screen once the page had been scrolled, and a field that lost focus on every keystroke. So the browser tests open every dialog from a scrolled-down page and assert its box sits inside the viewport once its entrance animation has finished, type amounts one key at a time rather than with `fill()`, and walk dialogs with Tab, Shift+Tab and Escape. Each of those checks was confirmed to fail with its bug reintroduced.

Payment apps are never really opened: navigation to Venmo, Cash App or Stripe is answered locally, and the test asserts where the app was sent.

### `settlements.group_id` does not cascade
Every other foreign key cascades. This one deliberately does not: settlements are money-movement records and must survive an attempt to delete their group. The consequence is that a group with payment history cannot be hard-deleted, which is the correct outcome.

### Archiving and deleting a group: creator only, settled only, deletion is soft
The creator gets one dialog with two choices. **Move to archive** keeps the group for reference under its own Archived tab, for every member: readable, but every write route refuses it (`requireWritableGroupMember`), and the creator can restore it. **Confirm delete** removes it for everyone: `groups.deleted_at` is set and `requireGroupMember` answers 404 for it, so every route behaves as if it never existed, while its settlements stay as records.

Both need everyone at zero and no payment in flight, checked under the same per-group advisory lock that starting a payment takes, so closing a group can never hide a debt. The payment route re-checks for an archived group inside that lock too. Adding an expense doesn't take the lock, so an expense saved in the same instant as an archive could land in it; that leaves a visible balance in a restorable group rather than a lost one, and isn't worth serializing every expense for.

**Rejected:** hard delete with cascades, which would erase payment history; and archiving per person, which leaves the group active for everyone else and isn't what "delete" means to the person asking.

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

### Disputes and returns reverse a settlement; on dev the platform absorbs the loss
An ACH debit can be returned, and any payment disputed, after Stripe has reported it succeeded. `charge.dispute.created` moves the settlement to `reversed`, a released status, so the debt reappears in the group's balances and the payer owes it again. The warning logged carries the settlement id and nothing else.

By then the money has already been transferred to the recipient, and Stripe debits the dispute from the platform's balance. On dev, in test mode, the platform simply absorbs that. A real product would hold a reserve against returns, and on a lost dispute call `transfers.createReversal` to pull the amount back from the recipient's connected account, at the cost of their balance going negative if they had already paid it out.

### Destination charges, not direct charges
The payer's PaymentIntent is created on the platform account with `transfer_data.destination` routing funds to the recipient's connected account. The platform is merchant of record: it appears on receipts and owns refunds and disputes.

**Rejected:** direct charges, where the charge is created *on* the connected account. That is the Shopify model — independent merchants running storefronts. Squared's users are friends repaying each other, not sellers.

### Express accounts, not Custom
Stripe owns identity verification, the onboarding form, and the account-management dashboard.

**Confirmed the hard way:** an attempt to set `individual` and `external_account` on an Express account is refused — *"this application does not have the required permissions."* That refusal is the feature. Custom accounts would move KYC and its compliance surface onto this project.

### Accounts v1, not the v2 preview
Stripe now steers new Connect integrations to `POST /v2/core/accounts`. Probing the API showed it only accepts requests carrying `Stripe-Version: 2026-07-29.preview` — **v2 Accounts is still a preview feature.**

Staying on stable v1 (via the Accounts v1 support setting) because preview APIs change without notice, and the webhook idempotency and onboarding state machine — the most carefully tested parts of this project — are built on v1's event model. Rebuilding proven logic against an API that can shift underneath it is the wrong trade for something meant to keep working.

### The payer pays the bank-transfer fee
ACH settlements (dev only) charge the payer the debt plus Stripe's fee, and the fee goes to the platform as `application_fee_amount`. Stripe takes 0.8% of the charged amount, capped at $5, so the fee can't simply be 0.8% of the debt: Stripe takes its cut of the *total*. [`ach-fee.ts`](../src/lib/ach-fee.ts) finds the smallest total where `total − fee(total) ≥ debt`, in integer cents, so the recipient receives exactly what they're owed. On a $60 debt that's $60.49. A test sweeps every debt from 1¢ to $700 and a spread up to the maximum, checking the total covers the debt and one cent less wouldn't.

`amount_cents` stays the debt alone and the fee is stored separately in `fee_cents`, so balances never see it and history shows what was owed.

**Previously, and why it changed:** for card payments no `application_fee_amount` was set, so the platform paid ~2.9% + 30¢ and the recipient got the full amount. That was fine for a portfolio project with no real settlements. The same note said a payer-side surcharge was the right fix for anything real, because it keeps the core invariant (*you're owed $50, you get $50*), where `on_behalf_of` would quietly break it. Bank transfers are that fix.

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
