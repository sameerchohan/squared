# Engineering log

Bugs found while building this, how each was diagnosed, and what it changed. Kept because how a defect was *found* is usually more interesting than the patch.

Several of these were only findable by running the real thing — against real Postgres, real AWS, real Stripe. Every one of them would have passed a code review.

Entries 15 to 21 came from a single afternoon: the first time this Terraform was actually applied, on 31 August 2026. Five pull requests had planned the same configuration cleanly against the live AWS account before that day. Applying it found six failures in the first twenty minutes, and a seventh in the teardown. They are grouped at the end because what they have in common is more interesting than any one of them: a plan cannot evaluate string encoding, account entitlements, or trust chains, because none of those are consulted until a create call is made.

---

## 1. The "Add expense" button did nothing

**Symptom.** Clicking *Add expense* produced no request, no error, no feedback.

**Diagnosis.** Querying the database directly showed the expense never arrived, while the identical payload sent straight to the API returned `201`. That ruled out the server and pointed at the client. Reading the markup: `description` and `amount` carried the HTML `required` attribute, so the browser blocked submission with a native validation bubble — easy to miss in a wrapped flex row where the invalid field sits off to the side. The submit handler never ran, so the application's own validation never ran either, so nothing was ever displayed.

**Fix.** Every form now sets `noValidate` and validates in application code, so a rejected submit *always* renders a visible message beside the field that caused it. Exact and percentage splits additionally show a running "allocated" total so a mismatch is visible while typing.

**Lesson.** A silent failure is worse than a loud one. Native form validation is a silent failure by design when the invalid control is not in view.

---

## 2. `terraform validate` passed on a configuration that could not run

**Symptom.** None. Everything was green.

**Diagnosis.** Found by actually running Terraform rather than trusting the version constraint. The backend block uses `use_lockfile` — S3 native state locking — which requires **Terraform 1.10**, while `required_version` claimed `>= 1.6`. The configuration advertised support for versions it could not execute on, and `validate` does not check backend features against the declared version.

**Fix.** Constraint corrected to `>= 1.10`.

---

## 3. Performance Insights would have failed the first `terraform apply`

**Symptom.** None — caught before applying.

**Diagnosis.** AWS does not support Performance Insights on burstable micro and small instance classes, and the configuration enabled it unconditionally against a `db.t4g.micro` default. `terraform validate` cannot know this; it is a runtime AWS constraint.

**Fix.** Made it a variable defaulting to `false`, with the constraint documented at the declaration.

---

## 4. OIDC federation rejected with an opaque authorization error

**Symptom.** `Could not assume role with OIDC: Not authorized to perform sts:AssumeRoleWithWebIdentity`. The trust policy looked correct and matched every published example.

**Diagnosis.** Rather than guessing, a temporary CI step decoded the actual JWT and printed its claims:

```
sub: repo:sameerchohan@147352814/squared@1347870948:pull_request
```

not the universally documented:

```
sub: repo:sameerchohan/squared:pull_request
```

GitHub has moved to **immutable subject claims** that embed numeric account and repository ids, so that renaming a repository cannot silently break a trust policy — or worse, let whoever subsequently claims the freed-up name inherit access to the AWS role. It is a genuine security improvement, but essentially every tutorial still shows the legacy form, and the failure gives no hint that the subject is what is wrong.

**Fix.** Trust policy matches on the numeric ids with the names wildcarded, so a rename of either the account or the repository keeps working. Both forms are accepted.

**Lesson.** When an opaque auth error contradicts the documentation, read what the client actually sent instead of re-reading the docs.

---

## 5. Configuration drift between the code and the deployed role

**Symptom.** CI was green and the role worked, but `main` did not contain the fix that made it work.

**Diagnosis.** A `git push` had been rejected as non-fast-forward — the branch already carried commits pushed through the GitHub Contents API — so the merged PR was missing the local trust-policy change. The live role had the corrected policy; the source did not.

This is drift in the dangerous direction: the next `terraform apply` from `main` would have **reverted the live role and broken CI**, with the cause several commits behind whoever was debugging it.

**Fix.** Reapplied the change through a proper PR, then confirmed with `terraform plan` reporting *"No changes. Your infrastructure matches the configuration."*

**Lesson.** A rejected push is not a no-op. Verify what actually landed, and let `plan` be the arbiter of whether code and infrastructure agree.

---

## 6. The documented deploy sequence could not work

**Symptom.** None — caught by writing the runbook carefully.

**Diagnosis.** The ECS service definition references a container image by tag, but ECR is empty on a first apply. The documented order — apply everything, then build and push — would have failed on the very first deploy.

**Fix.** Sequence corrected: create the registry alone with `-target`, push an image, then apply the rest. Also documented `--platform linux/amd64`, since an arm64 image built on Apple Silicon starts and immediately dies against the `X86_64` task definition with an exec-format error.

---

## 7. Stripe misconfiguration surfaced as "Internal server error"

**Symptom.** The onboarding endpoint returned `500 Internal server error` on the first real Connect call.

**Diagnosis.** The server log carried the real message: *"You can only create new accounts if you've signed up for Connect."* Nothing was wrong with the code — Connect had not been enabled on the Stripe account — but the response gave the caller nothing to act on.

**Fix.** Stripe failures now map to distinct answers, because a misconfigured platform, a declined card, and an unreachable Stripe are three different problems: **402** declined, **503** misconfigured or unreachable, **429** rate limited. Detail is logged server-side and never returned.

**Lesson.** Collapsing every failure into 500 hides which one happened. This was only findable by making a real API call — a mocked Stripe would have returned success.

---

## 8. Stripe steering new integrations to a preview API

**Symptom.** Once Connect was enabled, account creation failed with *"Stripe no longer recommends Accounts v1 for new Connect integrations. Create connected accounts with POST /v2/core/accounts instead."*

**Diagnosis.** The instinct was to migrate — using the currently recommended API is normally the better choice. Probing the v2 endpoint directly revealed it only accepts requests carrying `Stripe-Version: 2026-07-29.preview`: **v2 Accounts is still in preview.** It also has its own event system, so migrating would have meant rewriting the webhook idempotency and onboarding state machine against an unstable API.

**Fix.** Enabled Accounts v1 support and stayed on the stable API. Reasoning recorded in [DECISIONS.md](DECISIONS.md#accounts-v1-not-the-v2-preview).

**Lesson.** "Recommended" and "stable" are not the same claim. Check which one an error message is actually making.

---

## 9. Connect enabled on the wrong account

**Symptom.** After completing the Connect signup, account creation still failed — but the error had *changed back* to the original "you haven't signed up for Connect."

**Diagnosis.** The changed error was the clue: the v2 blocker was gone, so the v1 setting had taken effect. Comparing ids showed the API key belonged to `acct_1U9U2ADmkAUkXG8V` (a **sandbox**) while the signup had been completed on `acct_1U9TrCDPAshd8ZJO` (the main account). Stripe sandboxes are isolated environments and require their own Connect enablement.

**Lesson.** When an error message changes, that *is* the signal — even when the call still fails. Something moved.

---

## 10. Cost estimate was wrong by ~40%

**Symptom.** The README claimed ~$20–30/month.

**Diagnosis.** Recomputed line by line against real us-east-2 pricing: RDS storage and the ALB's hourly base rate had both been under-counted. Actual figure is **~$42/month**, or **~$0.057/hour**.

**Fix.** Corrected, and reframed around the number that actually matters for a portfolio deployment — hourly, since the stack is meant to be stood up, captured, and destroyed.

---

## 11. Teardown would not have worked

**Symptom.** None — found by reasoning through the destroy path before needing it.

**Diagnosis.** Three settings each block or outlive `terraform destroy`: deletion protection on the ALB and database makes `destroy` refuse outright; the final RDS snapshot outlives the instance and keeps billing for storage; and the seven-day secret recovery window **blocks re-creating secrets under the same names**, so a second deploy would have failed for a week.

That last one is the nastiest — it only appears on the *second* attempt, long after the first looked successful.

**Fix.** All three follow one `enable_deletion_protection` flag, defaulting to `false`.

---

## 12. Light-mode ochre failed WCAG AA

**Symptom.** None visually — it looked fine.

**Diagnosis.** Rather than eyeballing the palette, every foreground/background pairing was run through a contrast script in both themes. The warning ochre came in at **4.11:1** against white, under the 4.5:1 floor for body text. Everything else passed.

**Fix.** Darkened to 5.51:1.

**Lesson.** Contrast is measurable. Guessing at it is a choice.

---

## 13. React lint caught two real state bugs

**`setState` synchronously inside an effect**, twice. The second was in the theme toggle, reading `localStorage` into state on mount — which also would have produced a hydration mismatch, since the server cannot know the stored value.

**Fix.** Reload counters for the data-fetching case, and `useSyncExternalStore` for the theme — the correct primitive for reading external state, with a distinct server snapshot so hydration matches and no cascading render occurs.

---

## 14. A wrong number in the README

**Symptom.** The worked example claimed `Carol → Alice $480.00`.

**Diagnosis.** Checked against the actual test expectation rather than trusting the prose. The test asserts `49000` cents — **$490.00**.

**Lesson.** Documentation drifts from code silently. Every figure in the README is now taken from a test or a measurement.

---

## 15. The runtime image could not seed a database it had just migrated

**Symptom.** None yet — caught while preparing the first real deployment.

**Diagnosis.** The Dockerfile copied `scripts/migrate.mjs` into the runtime image and nothing else from `scripts/`. Locally this is invisible: seeding runs against Docker Compose with the whole repository on disk. It only matters where the database is unreachable from a laptop, which is exactly what RDS in private subnets is. Seeding has to run from the image, inside the VPC, or it cannot run at all.

A second problem sat behind the first. `bcryptjs` looks like it must already be present — the application hashes a password on every sign-in — but Next.js bundles it into the compiled server output, so nothing remains in the standalone `node_modules` for a plain script to import. The seed task would have started, resolved `drizzle-orm` and `pg` fine, and died on `ERR_MODULE_NOT_FOUND` for the one dependency that looked safest.

**Fix.** Both files copied into the runner stage. Seeding reuses the migrate task definition with an overridden command rather than adding a second definition, since that definition already injects `DATABASE_URL` and nothing else — precisely what the seed script reads.

**Lesson.** "It works locally" and "it works in the image" are different claims about different filesystems. The gap only shows up somewhere you cannot reach with a shell.

---

## 16. ACM refused to issue a certificate for a domain that pointed at Vercel

**Symptom.** `terraform apply` hung on certificate validation, then failed. The DNS validation record was correct and ACM confirmed it had been seen: `ValidationStatus: SUCCESS`.

**Diagnosis.** The validation succeeding and the certificate failing are two different gates, and only `FailureReason` distinguishes them:

```
FailureReason: CAA_ERROR
```

CAA records declare which certificate authorities may issue for a name, and **CAA lookups follow CNAMEs**. `squared.sameerchohan.com` is a CNAME to `cname.vercel-dns.com`, so the policy governing issuance for that name is Vercel's:

```
0 issue "sectigo.com"
0 issue "globalsign.com"
0 issue "letsencrypt.org"
0 issue "pki.goog"
```

Amazon is not on that list. ACM asked for permission and was refused. The zone apex has no CAA records at all — the entire restriction was inherited through the alias.

**Fix.** Deployed to `aws-squared.sameerchohan.com`, a sibling name rather than a child, whose CAA path is unrestricted all the way to the root. The certificate issued in under a minute. The alternative — adding `amazon.com` to CAA — is not available: a name that is a CNAME cannot carry its own records, and the CAA being served is not ours to edit.

**Lesson.** Delegating a hostname to a platform delegates more than traffic. Vercel's certificate policy became ours the moment we pointed a name at them, and it applies to anything that name aliases.

---

## 17. A single em dash aborted the first apply

**Symptom.** `terraform apply` failed after creating 48 of 53 resources.

```
InvalidParameterValue: Value (RDS Postgres — reachable only from application
tasks) for parameter GroupDescription is invalid. Character sets beyond ASCII
are not supported.
```

**Diagnosis.** EC2 rejects any character outside ASCII in a security group description. This repository uses em dashes freely in prose and comments, and one had made it into a resource argument that reaches an API.

Nothing upstream could catch it. The value is valid HCL, the provider does not constrain it, and the API is not consulted until the resource is created.

The failure also lands badly. `aws_db_instance` depends on this security group, so RDS was never created; the ECS service then sat at zero running tasks waiting for a `DATABASE_URL` secret version that did not exist. **The reported error was about punctuation and the visible symptom was a service that would not start.**

**Fix.** Plain punctuation, with a comment above the resource explaining why — because the surrounding style would otherwise reintroduce it on the next edit. Only this one description reached an EC2 API; the em dashes in `outputs.tf` and `variables.tf` never leave Terraform, and the two in `secrets.tf` go to Secrets Manager, which accepts UTF-8.

**Lesson.** When a partial apply fails, read the first error, not the loudest symptom. Everything downstream of a failed resource fails for reasons that have nothing to do with the cause.

---

## 18. Backup retention exceeded a Free-plan account's entitlement

**Symptom.** The next apply failed on `CreateDBInstance`.

```
FreeTierRestrictionError: The specified backup retention period exceeds the
maximum available to free tier customers.
```

**Diagnosis.** Seven days of automated backups is correct for a database holding payment records, and it is what the stack asked for. AWS accounts on the Free plan cannot have it. The entitlement is attached to the account's support plan and evaluated only at creation, so the plan output is byte-identical on an account that can create this database and one that cannot.

**Fix.** `backup_retention_days`, still defaulting to **7**. Lowering the default would have quietly downgraded the production configuration to suit one restricted account; instead the restricted account opts down in its own tfvars, alongside `use_nat_gateway` and `enable_performance_insights`, which exist for the same reason.

**Lesson.** A plan validates a configuration against an API. It does not validate it against your billing relationship.

---

## 19. RDS's certificate authority is not in Node's trust store

**Symptom.** Migrations failed against real RDS.

```
Error: self-signed certificate in certificate chain
code: 'SELF_SIGNED_CERT_IN_CHAIN'
```

**Diagnosis.** Three call sites carried the same comment and the same wrong assumption: *"RDS requires TLS; the bundled CA set validates it."*

It does not. RDS presents a certificate chaining to `Amazon RDS <region> Root CA RSA2048 G1` — a private Amazon root, not present in the Mozilla CA bundle Node ships with. `rejectUnauthorized: true` was correctly rejecting a perfectly valid certificate.

This blocked far more than migrations. The application pool is configured identically, and `/api/health` runs `SELECT 1`, so every task would have failed its health check and the service would never have reached a healthy target. The stack would have looked like a networking problem.

**Fix.** Amazon's global RDS trust bundle is committed to the repository, copied into the image, and referenced by `NODE_EXTRA_CA_CERTS` from both task definitions. That variable **adds** roots to Node's defaults rather than replacing them, so verification stays fully on. The bundle is committed rather than downloaded during the build so images stay reproducible.

The tempting fix — `rejectUnauthorized: false` — would have converted a certificate error into no certificate checking at all, on the connection carrying the database credentials. It would also have worked, which is what makes it dangerous.

**Lesson.** "TLS fails" and "TLS is misconfigured" are not the same finding. Read which check failed before deciding what to relax, because the fastest way to make a certificate error disappear is to stop checking certificates.

---

## 20. The stack had never actually converged

**Symptom.** With everything deployed and serving traffic, `terraform plan` still reported a change: the database parameter group, removing and re-adding an identical `rds.force_ssl` parameter. Applying it changed nothing. The next plan reported it again.

**Diagnosis.** `rds.force_ssl` is a **static** parameter. RDS applies it only on reboot and reports it back with `apply_method: "pending-reboot"`. The block declared no `apply_method`, so the provider supplied its default of `"immediate"`, which can never match what AWS returns. A permanent diff, invisible until something was actually deployed to diff against.

**Fix.** Declared explicitly. `terraform plan` now reports **No changes**.

**Lesson.** A clean plan against nothing proves nothing. Convergence — the code and the running infrastructure agreeing — is a stronger claim than creation, and it is only observable after an apply.

---

## 21. The teardown instructions described behaviour the code did not implement

**Symptom.** Caught during the pre-teardown audit, before running `destroy`.

**Diagnosis.** `infra/README.md` stated that the ECR repository, its images, and the budget alarm survive a `terraform destroy`. All three were in the application stack's state with no `prevent_destroy` and no separate lifecycle, so `destroy` would have deleted every one of them.

Worse, it would have **failed while doing it**. `aws_ecr_repository` has no `force_delete`, and the repository held images, so the teardown would have aborted partway through with `RepositoryNotEmptyException` — leaving a half-destroyed stack still billing.

**Fix.** Documentation corrected to describe what the code does. The three resources were removed from state before the destroy so they genuinely survived, which is what the README had promised. The real fix is architectural and is recorded as such: resources whose lifecycle differs from the application stack belong in a separate state file, exactly as `infra/bootstrap/` already does for the OIDC provider and CI role.

**Lesson.** Teardown is a code path. It had been written, documented, and never executed — and it was wrong in both directions at once: it claimed resources would survive that would not, and it would have crashed before proving either way.

---

## 22. The edit dialog opened at the top of the page, not where you were

**Symptom.** Scroll down the expense list, tap the pencil on an expense, and the screen froze: dimmed, no dialog in sight, no way to scroll. At the top of the page it worked, which is where it had always been tested. It survived two earlier dialog fixes (the `visualViewport` sizing and the single scroll region), both of which changed the dialog's own geometry and left the cause alone.

**Diagnosis.** The overlay is `position: fixed`, which should pin it to the viewport. It was rendered inside the page's `.animate-in` wrapper, whose entrance animation used `animation-fill-mode: both`. Holding the final keyframe keeps `transform` applied after the animation ends, and an element with a transform becomes the containing block for its fixed-position descendants. So the "full-screen" overlay was sized and placed against the page content instead. Measured in headless Chrome after scrolling 3000px, at both 1280px and 390px wide: the overlay was 5000px tall with its top 2996px above the screen, and the panel, at the overlay's top, was off-screen. The body scroll lock then held the page where it was.

**Fix.** `Dialog` renders through a React portal into `document.body`, so no ancestor's styling can re-parent it. The overlay now matches the viewport exactly wherever the page is scrolled. `.animate-in` uses `backwards` fill, so the wrapper keeps no transform after it finishes. `dialog.test.tsx` renders the dialog inside a transformed wrapper and asserts that it ends up at the document root.

**Lesson.** `position: fixed` is relative to the viewport only when no ancestor has a transform, filter, or `will-change` on those properties. A modal that depends on where it sits in the tree breaks the first time someone adds an entrance animation above it, and no amount of fixing its own sizing will help. Portal it.

---

Entries 23 to 33 come from one audit of production on 10 December 2026: promoting the `squared-trip` development deployment to production, merging its data in, and then working through every feature against the live site. The audit used the production database directly, real Chrome throttled to a phone on 4G (150ms RTT, 6.4Mbps, 4x CPU slowdown), and throwaway accounts that were deleted afterwards.

---

## 23. Three features went live without their migrations

**Symptom.** On the live site, opening a group showed no expenses. `/api/groups/:id/expenses`, `/settlements` and `/guests` all returned 500.

**Diagnosis.** The Vercel logs named the failing queries: `expenses.itemization`, `settlements.method` and the `group_guests` table did not exist. Cash settlements, guests and itemised bills had been merged and deployed on 15 September, but migrations 0003–0005 never ran. The production database's `drizzle.__drizzle_migrations` stopped at 0002. Vercel builds ran `next build` and nothing else; migrations were a manual `npm run db:migrate` that nobody had run against production. So for almost three months the deployed code queried columns the database did not have.

**Fix.** First confirmed it was the right database (read-only queries found the demo users and three applied migrations), then applied 0003–0005. All three are additive: new tables, plus new columns that are either nullable or have defaults. Every endpoint returned 200 straight afterwards. To keep it from recurring, `vercel.json` now runs `scripts/migrate-on-deploy.mjs` before the build. It migrates only when `VERCEL_ENV=production`, because preview deployments share the production `DATABASE_URL` and an unmerged branch must not be able to change the production schema. If a migration fails, the build fails and the previous deployment stays live.

**Lesson.** Deploying code and changing the schema were two steps, and only one of them was automated. Anything that has to happen on every deploy belongs in the deploy itself.

---

## 24. Receipt scanning and password-reset email were switched off in production

**Symptom.** Comparing the two Vercel projects' environment variables (names only): production had no `OPENAI_API_KEY`, and neither project had `RESEND_API_KEY` or `EMAIL_FROM`.

**Diagnosis.** Both features turn themselves off when unconfigured, by design: the scan button is hidden, and a reset link is written to the server log instead of being emailed. That is the right behaviour in development. In production it meant scanning was invisible and nobody who forgot their password could get back in, with nothing in the UI to say so.

**Fix.** Added all three variables to production only, as sensitive values. Checked by sending from `noreply@sameerchohan.com` to Resend's test inbox (accepted; a subdomain was rejected as unverified), and by scanning a generated receipt through the live API. All four line items, tax, tip and total came back exact, in 5.7s.

**Lesson.** A feature that degrades quietly also stays broken quietly. Promoting an environment means comparing its configuration as well as its code.

---

## 25. `npm ci` could not install the branch being promoted

**Symptom.** `npm ci` failed on the development branch: `package.json and package-lock.json ... are not in sync`, with several missing `@emnapi/*` and `esbuild` entries.

**Diagnosis.** The branch added `@testing-library/*` and `jsdom` without a lockfile regenerated to match. The development deployment had worked anyway, because Vercel's install step is more forgiving than `npm ci`. CI would have failed the first time this branch opened a pull request. The new packages also require Node 22 or later, while CI and the Dockerfile pinned Node 20 and Vercel was already building on 24.

**Fix.** Regenerated the lockfile on Node 24 and moved CI and all three Dockerfile stages to Node 24, so the three environments build on the same runtime.

**Lesson.** "It deployed" and "it installs reproducibly" are different claims. CI's `npm ci` is the one that matters.

---

## 26. Development and production were different databases, with different people in them

**Symptom.** After promotion, a user's password that worked on the development site failed on production.

**Diagnosis.** The two Vercel projects used separate Neon databases. Development held the real usage: 11 users, 4 groups, 68 expenses, 320 shares, 2 guests and 13 settlements (all cash). Production held the demo accounts plus three real ones. Two email addresses existed in both, with different user ids and password hashes. On production, those two were empty shells: one owned an empty copy of a group that held 32 expenses in development, and the other had nothing at all.

**Fix.** Merged development into production in one transaction rather than replacing it, which would have deleted the demo accounts the README links to. The script first wrote a JSON backup of every production table. It then deleted only the two empty duplicates and the empty group, refusing to continue if any of them owned data. Next it copied every development row with its original id and password hash, in foreign-key order. Finally, before committing, it compared an md5 of each table's development rows with the same rows in production.

The first dry run failed that comparison, correctly: `pg` parses `timestamptz` into a JavaScript `Date`, which keeps milliseconds while Postgres stores microseconds, so every timestamp would have been silently rounded. Timestamps now travel as text, and the dry run matched byte for byte. After committing, both databases were served by the same build, side by side, and every read endpoint compared for every migrated user: **112 of 112 responses identical**.

**Lesson.** A data migration needs a verification step that can fail. Here the check found a precision loss that no one would have noticed by looking at the data.

---

## 27. A Stripe account created elsewhere could never be resumed

**Symptom.** Found while reviewing the merge: three migrated users carried Stripe Connect account ids created while connected to development, with status `pending`.

**Diagnosis.** If development had been connected to a different Stripe account than production, or if the keys ever move from test to live mode, those ids are unreachable with the production key. Stripe answers with `account_invalid` or "No such account". `/api/stripe/onboard` always tried to resume the stored account, so those users would have hit "Payments aren't fully configured on this server" on every attempt, with no way out.

**Fix.** `src/lib/stripe-account-errors.ts` recognises exactly those two errors. Network failures, rate limits and authentication errors are deliberately excluded, so a transient failure can never discard a working account. On either error, onboarding clears the stored id and creates a fresh account, using an idempotency key distinct from the original so Stripe cannot replay the cached response for the dead one. Status sync resets the user to `not_started`. Covered by unit tests.

**Lesson.** A stored external id is only valid relative to the credentials that created it. Switching from test to live keys would have orphaned every connected account in the database the same way.

---

## 28. Returning from Stripe onboarding did nothing

**Symptom.** Onboarding sends users back to `/?stripe=return`, or to `/?stripe=refresh` when the link has expired. The dashboard ignored both query parameters.

**Diagnosis.** After finishing onboarding, a user's status changed only when the `account.updated` webhook arrived or they clicked Refresh. An expired link left them on the dashboard with no explanation, although Stripe documents that `refresh_url` should immediately issue a fresh link.

**Fix.** `?stripe=return` now calls `/api/stripe/sync` once and reloads, so a completed setup shows as active straight away. `?stripe=refresh` shows a notice and redirects to a newly created onboarding link. The query string is removed with `history.replaceState` (not the router, which would re-render the page on the server), so reloading the page doesn't repeat either action.

Verified the rest of the Stripe flow on production at the same time. A $1.00 test-mode Checkout session was created through the API and left unpaid. When it expired 30 minutes later, Stripe delivered `checkout.session.expired`, the webhook verified the signature and recorded the event, and the settlement moved to `failed`, which returns the debt to the group's balances. The test row was then removed.

---

## 29. The group page made seven requests before showing anything, and seven more after every change

**Symptom.** On the throttled phone profile, a group took a median of **704ms** to show its data on a warm cache (1.0–1.4s cold), and the dashboard **541ms**. Both rendered a skeleton first.

**Diagnosis.** Both pages were client components. A visit downloaded an empty shell, then the JavaScript, and only then asked for data: two requests on the dashboard, and seven on the group page (`me`, group, guests, scan availability, expenses, balances, settlements). Each request was its own serverless invocation, with its own session check, membership check and, on a cold instance, its own database connection. Every change, such as adding an expense, repeated all seven. Server time was small (20–60ms per request); the cost came from the round trips and the ordering.

**Fix.** `src/server/group-data.ts` now holds all the reads. The existing API routes, a new `/api/groups/:id/overview`, and the pages call the same functions, so the first render and a later refresh can't disagree. Independent queries run concurrently: expenses, shares and guest shares are selected by group, so they no longer wait on a list of expense ids. Both pages are server components that render with the data in the HTML. The client views start from that data, and after a change refresh through one `/overview` request. Results are returned as plain JSON (dates as ISO strings) with a `Jsonified<T>` type, which caught two places where the client types expected strings and the server's were `Date`.

To check the rewrite, the previous production build and the new one were run side by side against the production database, using the same session secret. Every read endpoint was compared for all 17 users, along with `/overview` against the seven old endpoints combined, the server-rendered pages, non-member access, malformed ids and signed-out redirects: **877 of 877 identical**.

**Effect.** Measured on production with the same phone profile, median of 15 runs:

| | Before | After |
|---|---|---|
| Group page, time to data | 704ms | **415ms** (−41%) |
| Dashboard, time to data | 541ms | **364ms** (−33%) |
| Requests to load a group | 7 | **0** |
| Requests after each change | 7 | **1** |

---

## 30. Two queries returned rows in whatever order the planner chose

**Symptom.** The old-versus-new comparison in entry 29 matched on everything except one group, where the people listed under an expense, and the guests on another, came back in a different order. The data was identical.

**Diagnosis.** Neither the old share query nor the old guest-share query had an `ORDER BY`. With `EXPLAIN`, the old query was a sequential scan, so it returned rows in physical insertion order. That order matched what the server had shown on 32 of 32 expenses checked, against 10 of 32 for ordering by user id. The new queries join through `expenses`, so the planner could choose a different order, and would again if the tables grew or the plan changed.

**Fix.** Both queries now order by `ctid`. That is the insertion order users had always seen, and shares are never updated in place (edits delete and re-insert them), so it stays stable. The comparison then matched exactly.

**Lesson.** A query without `ORDER BY` returns rows in no promised order, even when it has looked stable for months.

---

## 31. A loading skeleton made the server-rendered page slower

**Symptom.** After entry 29, the group page was still about 220ms slower than the dashboard, even though its server time was only about 85ms longer.

**Diagnosis.** A route-level `loading.tsx` had been added so in-app navigation would show a skeleton straight away. It also wraps the page in Suspense, so a direct visit streamed the skeleton first and the content after it. React 19 deliberately holds back revealing streamed content for a short time after a fallback has been shown, to avoid flicker, so the skeleton was holding the content back. The dashboard escaped only because its data was ready before the first flush. A local A/B test of the same build with and without the loading files, against the production database, confirmed it: the group page went from 555ms to 448ms and the dashboard from 544ms to 368ms.

**Fix.** Removed both `loading.tsx` files, so a direct visit gets the finished page in one response. In-app clicks still get immediate feedback from `NavArrow`, which uses `useLinkStatus` to turn the arrow on the clicked link into a spinner. Without streaming, the pages' `redirect()` is a real 307 again, including for expired or forged cookies. That made the `proxy.ts` shipped alongside entry 29, which existed only to give signed-out visitors a real redirect, unnecessary, so it was removed.

**Lesson.** A loading state helps only when there is a wait to cover. When the server already has the data, showing a skeleton first makes the page slower.

---

## 32. Duplicate registrations, and malformed ids, returned 500

**Symptom.** The end-to-end run against production registered an email that already existed and got `500 Internal server error` instead of "An account with that email already exists". Requesting `/api/groups/not-a-uuid/expenses` also returned 500.

**Diagnosis.** `isUniqueViolation` checked `error.code === "23505"`. drizzle-orm wraps every driver error in a `DrizzleQueryError`, with the Postgres error, and its code, one level down as `cause`. So the check never matched, and the 409 it was written for had never been returned. A malformed id in the URL failed the same way, as an invalid uuid (`22P02`) that fell through to "unhandled".

**Fix.** `pgErrorCode()` reads the SQLSTATE through the wrapper. `isUniqueViolation` uses it, and `apiHandler` now answers `22P02` with 404, the same answer as a well-formed id that matches nothing. Request bodies are validated with Zod before reaching the database, so in practice only path parameters can produce that error. Tests build the error in the exact shape drizzle throws it.

**Lesson.** A test of an error check needs an error shaped like the real one. A bare `{ code: "23505" }` passes while the real wrapped error fails.

---

## 33. Removing someone else's member gave the wrong reason

**Symptom.** In the end-to-end run, a member who is not the group's creator tried to remove the creator and was told "E2E A is owed $31.09 in this group. Settle up first." (409).

**Diagnosis.** The authorization itself was correct: `canRemoveMember` checks the creator rule first, so the removal could never have gone through. The route, though, chose its error message by looking at the balance before the reason, so a permission refusal was reported as a balance problem. Someone in that position would settle up and then be refused again.

**Fix.** The route answers "Only the group's creator can remove other members." with 403 before anything else, and only then makes the balance message specific.

---

## 34. Every cold start logged a "SECURITY WARNING" at error level

**Symptom.** Filtering production's logs to error level to look for real failures returned 17 lines in 20 minutes. 15 of them were the same `pg` message: "SECURITY WARNING: The SSL modes 'prefer', 'require', and 'verify-ca' are treated as aliases for 'verify-full'".

**Diagnosis.** Neon's connection string carries `sslmode=require`. The app already configures TLS itself (`ssl: { rejectUnauthorized: true }`), and `pg` already treats `require` as full verification, so the parameter changed nothing except to make `pg` warn about its future meaning, once per cold start. The two real errors in that window (entry 32) were buried among the warnings.

**Fix.** `src/db/index.ts` and `scripts/migrate.mjs` drop `sslmode` from the URL before handing it to `pg`. Verification is unchanged: certificates are still checked against the system trust store with `rejectUnauthorized: true`. A build served against the production database answered health and sign-in with no warning logged.

**Lesson.** Log noise has a cost: it hides the errors you need to see. Fifteen harmless warnings made two real 500s easy to miss.

---

## 35. Every preview deployment ran against the production database

**Symptom.** Setting up a separate dev environment started from a comment in `scripts/migrate-on-deploy.mjs`: "Preview deployments share the production DATABASE_URL on Vercel." `vercel env ls` confirmed it, and showed more. `DATABASE_URL` and `JWT_SECRET` on the `squared` project are both scoped to Production *and* Preview, so a preview of any branch, merged or not, reads and writes production data and signs sessions with the production secret. The deploy script only stopped previews from *migrating* production. Their code still ran against it.

**Diagnosis.** The assumed dev environment, `squared-trip.sameerchohan.com`, turned out not to be a preview at all. It is a separate Vercel project with no git connection, last deployed from the CLI 71 days earlier, on its own Neon project. So there was no dev environment tracking the code, and the previews that did track it were pointed at production.

**Fix.** Dev becomes a Preview deployment of a long-lived `dev` branch, with its own `DATABASE_URL`, `JWT_SECRET` and `APP_ENV=dev` scoped to that branch, on a Neon branch seeded without real user data. `scripts/deploy-target.mjs` decides who may migrate: production builds, and Preview builds of `dev` with `APP_ENV=dev` that can show their database host isn't production's. A dev build that can't tell which host is production refuses, rather than assuming it's safe. Eleven tests cover the decision. `DATABASE_URL` and `JWT_SECRET` are now Production-only, and every other preview gets the dev database and a secret of its own, so no preview can touch production data or mint a production session. Dev now lives at `dev-squared.sameerchohan.com`; the old `squared-trip` address was retired.

**Lesson.** A guard on one dangerous action (migrating) made the shared database look handled. The bigger risk was the code that runs every day against it.

---

## 36. A schema-only database branch would have failed its first migration

**Symptom.** The dev database was created as a Neon schema-only branch of production, so that no real user's data was ever copied into it. Before pointing a deploy at it, a check showed all 9 application tables present, but `drizzle.__drizzle_migrations` had 0 rows.

**Diagnosis.** A schema-only branch copies every table's definition and none of its rows, and drizzle's migration journal is just another table. With the schema present and the journal empty, the migrator would have tried to apply `0000` again on the first dev deploy and failed on "relation already exists". The migration step runs before the build, so that would have been a failed deploy.

**Fix.** The branch held no data, so both schemas were dropped and the six migrations applied from scratch, the same way CI's migrations job builds a database. The journal then read 6 rows and the seed loaded on top.

**Lesson.** A migration journal is data, not schema. Anything that copies a database's structure without its rows leaves the journal and the tables disagreeing about what's applied.

---

## 37. A phone-number CHECK that would have broken every phone save

**Symptom.** Reading the generated migration for the new payment-handle columns, the phone constraint said `phone_e164 ~ '^+[1-9][0-9]{7,14}$'`. The schema in TypeScript said `'^\+[1-9]…'`.

**Diagnosis.** The constraint is written inside a tagged template (`` sql`…` ``), and in a template literal `\+` is just `+`, so the backslash never reached SQL. `^+` isn't a valid Postgres regex: a quantifier after an anchor fails with "quantifier operand invalid". The migration would still have applied, because every existing row's phone is NULL and `phone_e164 IS NULL OR …` never evaluates the regex. So the failure would have waited for the first person to save a phone number, and then every save would have failed with a 500, for everyone.

**Fix.** The pattern uses `[+]`, a character class that needs no escaping in any of the layers between TypeScript and Postgres. Database tests save a valid number and assert that `2815550123`, `1+2815550123` and four other malformed values are each refused by `users_phone_e164_check`, named explicitly so a test can't pass because some other rule, or an invalid pattern, failed.

**Lesson.** A regex in SQL in a template string goes through two escaping layers, and a pattern behind `IS NULL OR` isn't checked until the first real value arrives, which is after the deploy. Read the generated SQL, and test the constraint with a value it should accept as well as ones it should refuse.

---

## 38. Removing a member could race with recording a payment

**Symptom.** Found while adding the rule that a member with a payment awaiting confirmation can't leave. The removal route read the member's balance and then deleted the membership, in separate statements with no lock.

**Diagnosis.** Settlement creation validates and inserts under a per-group advisory lock; removal didn't take it. So between removal reading "balance zero" and deleting the membership, a settlement could be recorded against that member, leaving a payment, or with this release a claim waiting for confirmation, attached to someone no longer in the group.

**Fix.** Removal now runs its reads and the delete in one transaction holding the same `pg_advisory_xact_lock(hashtext(group_id))`, so the two operations are serialized per group. The queries inside run one after another, since a transaction is one connection and `pg` is retiring concurrent queries on a single client. Database tests drive the route with a real session stub for payer, payee, creator, bystander and outsider.

**Lesson.** A lock protects an invariant only if every writer that depends on it takes the lock. The settlement path had one; the path that removed the other side of the settlement didn't.

---

## 39. Builds failed when Google Fonts didn't answer

**Symptom.** CI's `ci` job failed twice in one day with `Module not found: Can't resolve '@vercel/turbopack-next/internal/font/google/font'`, 24 times over, once per font file. Both times a re-run of the same commit passed, and the Vercel build of the same commit had passed too.

**Diagnosis.** `next/font/google` downloads the typeface from Google during the build, so it can be served from the app's own domain. When that request fails, Turbopack can't resolve the font module and the whole build fails. The download had nothing to do with the code under review, but a network blip took the build down regardless, and a re-run only hides it until the next time.

**Fix.** IBM Plex Sans is served through `next/font/local` from four committed WOFF2 files (Latin, weights 400 to 700, with the SIL Open Font License beside them). The compiled CSS has four `@font-face` rules pointing at the app's own `/_next/static/media` and no Google URL. The Latin subset is the same one Google served, so no glyph changed.

**Lesson.** A build that fetches from the internet is a build that fails when the internet does. Anything fixed, like a typeface, belongs in the repository.

---

## 40. A race test that passed with the locks removed

**Symptom.** Checking whether the new tests could fail, the test for "a confirm and a cancel arrive at the same moment, only one wins" still passed three runs in a row after both the advisory lock and the `FOR UPDATE` row lock were taken out of the resolve route.

**Diagnosis.** The test fired the two requests with `Promise.all` and asserted one 200 and one 409. Two requests from one process rarely overlap inside the few milliseconds that matter: the first usually committed before the second read the row, so the second saw "already confirmed" and returned 409 without any lock involved. A first fix, checking that the second request was "still running after 500ms", passed without the lock too: against a remote database a handful of round trips takes that long on its own.

**Fix.** The race is now forced and observed rather than hoped for. `holdTransaction()` opens a transaction on its own connection, takes the group's lock and makes the conflicting change; the request under test runs; `someoneIsBlocked()` asks `pg_locks` until a session is waiting on a lock it hasn't been granted; only then is the held transaction committed, and the request has to see the change. With the locks removed, the resolve test and the "can't pay the same debt twice" test now fail every time. The held transaction rolls itself back if a test fails first, so one failure can't hang the suite.

The same check showed one thing working that wasn't expected to need the lock: two simultaneous payment-app claims for the same pair are refused even without it, because the partial unique index makes the second insert wait on the first's uncommitted row. That test is kept as evidence the index holds on its own.

**Lesson.** A concurrency test that passes isn't evidence until it has been seen to fail without the thing it protects. Forcing the overlap and asking the database who is waiting makes it deterministic.

---

## 41. Every dialog with a field in it lost focus on each keystroke

**Symptom.** A component test typed "60.01" into the new pay dialog's amount field and the field held "6". The end-to-end tests had passed, because Playwright's `fill()` sets the whole value in one event.

**Diagnosis.** `Dialog` registered its keyboard handler and its open-time focus in an effect that depended on `onClose`. Callers pass `onClose` inline, which is a new function on every render. The new pay, Trust and bank dialogs keep the amount in the same component that renders the dialog, so each keystroke re-rendered it, changed `onClose`, re-ran the effect, and the effect's cleanup sent focus back to the button that opened the dialog before the panel took it again. Only the first character ever reached the field. Older dialogs escaped only because their fields kept their state inside a child component, so the dialog's parent didn't re-render while someone typed.

**Fix.** `Dialog` keeps the latest `onClose` in a ref and reads it when Escape is pressed, so the effect depends only on whether the dialog is open. A dialog regression test types through a re-rendering parent; it fails on the old `Dialog` and passes on the new one. The end-to-end tests now type amounts one key at a time, and they too fail with the old `Dialog` on both phone and desktop.

**Lesson.** An effect that manages focus must not depend on a callback prop. And a test that sets a field's value in one go isn't testing typing.

---

## 42. A seeded payment that could never finish

**Symptom.** Before releasing settlement modes to prod, the release checklist queried prod for Stripe settlements still `pending` or `processing`, because prod's Stripe is switched off in this release and nothing would move them afterwards. It found one: $150 from Sofia to Daniel in "Lisbon, October", processing since 28 August.

**Diagnosis.** It had no Checkout session and no payment intent, so it had never touched Stripe. `scripts/seed.mjs` creates it on purpose, so the demo shows a payment in every state. While prod could take bank transfers that was only cosmetic. Once it can't, the row would read "Bank transfer · Processing" forever, keep $150 of the debt reserved, and stop that group from ever being archived or deleted, which needs nothing in flight.

**Fix.** With Sameer's approval, that one row was marked `succeeded` on prod, guarded by its id, method, status and missing session so it couldn't touch anything else; the query then showed none left. The seed now creates it as paid.

**Lesson.** Seed data is part of the product's state. When a feature is switched off, check that nothing seeded still depends on it.

---

## 43. Every push to dev showed a failing CI run, unnoticed for a day

**Symptom.** Opening the release PR from `dev` to `main`, its checks listed one `terraform-plan` failure: "Not authorized to perform sts:AssumeRoleWithWebIdentity". It came from the push run on `dev`, not the PR run. The history showed the same failure on all twelve pushes to `dev` since the branch was created.

**Diagnosis.** Phase 1 added `dev` to the branches whose pushes run CI. The `terraform-plan` job assumes an AWS role through GitHub OIDC, and that role's trust policy accepts only pull requests and pushes to `main`. So every merge into `dev` produced a red run. Every other job passed, and every PR's own checks were green, which is what was being watched, so nobody saw it.

**Fix.** `terraform-plan` now runs on pull requests from this repository and on pushes to `main`, and is skipped on pushes to `dev`. Nothing loses coverage: every change is planned on its PR into `dev` and again on the release PR into `main`. The AWS trust policy stays as narrow as it was.

**Lesson.** A pipeline has more than one trigger. After changing when CI runs, watch the runs it newly creates, not only the PR checks already being watched.

---

## 44. Inviting an address twice would have revealed a block

**Symptom.** Reviewing the invite endpoint before writing its tests: the first invite to a typed address answers `sent: 1` whether or not it was suppressed. A second invite to the same address answered `alreadyInvited: 1` when the first was a real pending invite, but `sent: 1` again when the first had been suppressed.

**Diagnosis.** The "already invited" check looked only at `status = 'pending'`. A suppressed invite (the recipient blocked the sender, or takes invites only from friends) didn't count, so each repeat stored another suppressed row and answered "sent". Anyone could send an address twice and compare the answers to learn that it belongs to a Squared account that has blocked them.

**Fix.** The check, and the step that closes lapsed invites before a fresh one, now treat `suppressed` like `pending`. A test sends two addresses twice, one plain and one belonging to someone who blocked the sender, and requires both repeats to answer `alreadyInvited: 2`. It fails with the old query.

**Lesson.** Making the first answer look the same isn't enough to stop enumeration. Every follow-up answer has to look the same too.

---

## 45. Undo on a declined invite would have declined it anyway

**Symptom.** A component test for the dashboard's Invites card pressed Decline, then Undo, waited ten seconds and expected no request. The first version of the card sent the decline the moment Undo was pressed.

**Diagnosis.** Decline is held for five seconds so it can be undone, and a decline still waiting is sent if the page is left. That "on leaving" send was an effect cleanup depending on the waiting decline. React runs a cleanup whenever its dependencies change, not only on unmount. Undo cleared the waiting decline, which changed the dependency, which ran the cleanup, which sent the decline. The timer firing normally caused the same thing, so it would also have been sent twice.

**Fix.** The waiting decline is mirrored in a ref, and the unmount-only effect reads the ref. Five tests cover the timing: nothing is sent before five seconds, exactly one request after; Undo sends nothing, ever; a second decline sends the first straight away; leaving mid-wait sends once; leaving afterwards sends nothing more. Putting the old effect back fails four of them.

**Lesson.** An effect cleanup isn't an unmount handler unless its dependency list is empty. The same mistake as entry 41, from the other direction.

---

## 46. A canceled invite came back as "Didn't join"

**Symptom.** The new invitations browser test canceled an invite from the Members card, then expected the Invited list to be gone. The list stayed, now showing the address as "Didn't join" with an Invite again button.

**Diagnosis.** The group's invite list showed everything not accepted that had been answered in the last 30 days, so the "didn't join" rows covered declines, lapses, and the cancel the owner had just made.

**Fix.** Canceled invites aren't listed. They were withdrawn on purpose, or replaced by a fresh invite. The DB test for canceling now checks the list is empty.

**Lesson.** "Every state except X" lists pick up states added later. Name the states a list is for.

---

## 47. Joining by link after declining left old expenses on the payer

**Symptom.** Working through the decline rules: a friend put in an expense while invited declines, so the payer covers their part. If they later join through the group's link, the expense still said they "didn't join" and the payer still covered them, although they were now a member.

**Diagnosis.** A share counts if it has no invitation, or its invitation is pending or accepted. Joining by link accepts only a *pending* invite, so the declined one stayed declined, and the share stayed tied to it.

**Fix.** Joining a group, by link or by accepting, clears the invitation from every share the new member holds in that group, so a member's share always counts. A test declines, joins by link, and checks the balance and the flag. It fails without the change.

**Lesson.** When a record's meaning depends on another record's status, check every path that changes that status, not only the one being built.

---

## 48. Three component tests failed about one run in ten

**Symptom.** While recounting tests for this PR, the unit suite failed once in nine runs, then passed. Repeated runs found three tests that each failed now and then: two in the pay dialogs ("updates the fee for a partial payment", typing an amount) and one in the decline dialog (pasting a long reason). A new add-people test failed the same way on its first run.

**Diagnosis.** `Dialog` moves focus to its panel 20 ms after it opens, on purpose, so a phone doesn't open the keyboard before the title has been read. The tests opened a dialog and started typing straight away. When the suite was busy, the 20 ms timer fired mid-typing, and the remaining keystrokes went to the panel. A person can't type within 20 ms of a dialog opening, so the app was fine. The tests were racing a timer.

**Fix.** Every test that types into a dialog first waits for the dialog to take focus, the way the dialog regression test already did. Fifteen repeated runs of the affected files, and six of the full suite, all passed.

**Lesson.** A test that passes most of the time is a race nobody has looked at yet. Repeat the suite before trusting a count.

---

## 49. Avatars in the Invited list had no size

**Symptom.** Screenshots of the Members card at 375px showed the avatars in the new Invited list as thin slivers, with the initials spilling out ("DK", and "N" for a typed address). They looked fine in the unit tests and at desktop width.

**Diagnosis.** `Avatar` uses its `className` *instead of* its default `h-8 w-8`, not on top of it. The Invited rows passed `className="opacity-60"` to fade invitees, which dropped the size. The avatar then took only the width its text needed, and a long name or address squeezed it further. jsdom doesn't lay anything out, and no browser test measured the avatar.

**Fix.** The Invited rows pass `h-8 w-8 opacity-60`. Every other `Avatar` with a `className` already gives a size (checked with a grep). The invitations browser test now asserts each Invited avatar is at least 30×30 px on phone and desktop, in both themes.

**Lesson.** Look at the screenshots, not just the test counts. A prop that replaces a default instead of adding to it is easy to misuse, so the test now checks the size on screen.

---

## 50. The on-screen check measured a sheet before it finished rising

**Symptom.** On CI, the first invitations test failed on the phone: the sheet's Send button was "below the screen", 744.6px against a 740px viewport. It passed locally, and passed on the retry in dark mode.

**Diagnosis.** `expectFullyVisible` waits for animations to finish before measuring, but it asked only the element and its children (`getAnimations({ subtree: true })`). A phone sheet's 16px rise runs on the panel that contains the button, so nothing was waited for. On the slower CI runner the button was measured with about 4px of the rise left. Earlier tests passed this check on whole dialogs, where the animation is on the element itself.

**Fix.** The helper waits for every finite animation in the document before measuring. This also covers any test that checks a control inside an animating container.

**Lesson.** "Wait for animations" has to include the ones on the element's ancestors. A check that passes on a fast machine and fails on a slow one is timing-dependent, not flaky.

---

## 51. The add-people sheet pushed Send off a phone screen

**Symptom.** Running the invitations browser test against dev, the phone check failed: the sheet's Send button's bottom edge was at 752px on a 740px screen. With a few friends listed, the sheet grew taller than the screen and Send and Cancel ended up below the bottom edge. With 10 friends, Send was at 1466px. I had missed it in my own PR D screenshots: the button was half cut off at the bottom edge and I read it as fine.

**Diagnosis.** The sheet's search row and footer were `position: sticky`, meant to stay put while the list scrolled. But the Dialog panel has `overflow: hidden` for its rounded corners. A sticky element sticks within its nearest scrolling or clipping ancestor, here the panel, which never scrolls. So nothing stuck: the whole sheet scrolled as one block inside the overlay. Locally the test passed by a few pixels, because the friend list was one row shorter.

**Fix.** The sheet is capped at `100dvh − 9rem` on a phone and `100dvh − 12rem` from `sm` up. Search and footer don't shrink. Only the list between them scrolls (`min-h-0 flex-1 overflow-y-auto`). A new browser test gives one person 10 friends and checks, on phone and desktop in both themes, that:
- Search and Send are fully on screen;
- the last friend can be reached by keyboard and scrolls into view inside the sheet.

On the unfixed build the test fails (Send at 1466px); on the fixed build it passes.

**Lesson.** `sticky` inside an `overflow: hidden` parent doesn't stick. For a sheet with a fixed header and footer, cap the height and scroll the middle. And test with realistic data: one or two friends hid the bug, ten exposed it.

---

## 52. The phone header got too wide, and the sideways-scroll check couldn't see it

**Symptom.** Screenshots of the new Friends page at 375px showed the header's Sign out button cut off at the right edge. A full-page screenshot showed a strip down the right side: the whole page scrolled sideways by 13px. Every browser test that checks "no sideways scroll" had passed on the phone.

**Diagnosis.**
- **The header:** adding the Friends link made the masthead's controls 388px wide on a 375px screen.
- **The check:** `expectNoSideways` compared `scrollWidth` with `window.innerWidth`. On an emulated phone (`isMobile`), as on a real one, the browser widens its layout viewport to fit content that overflows. A probe measured `scrollWidth` 388 and `innerWidth` 388. The difference was zero exactly when there was a bug to find, so the check could never fail on a phone.

**Fix.** The check now measures against the device's own width (`page.viewportSize().width`). The header drops the small person icon beside the avatar on phones (the avatar link already goes to the account page, with the same label), which brings it to exactly 375px. The full suite was then rerun under the stricter check: no other page scrolls sideways.

**Lesson.** A check that compares a value with something derived from the same layout can be blind to the very thing it checks. Measure against a fixed reference, and confirm the check fails on the known bug (here, the old check passed on the 388px page).

---

## 53. Two test workers signed up the same person

**Symptom.** With the browser suite running on two workers, one invitations test failed at sign-up: "An account with that email already exists" (409). It passed alone and on one worker.

**Diagnosis.** The `person()` helper built each address from the run's start time in base 36 plus a counter. Each worker loads the helper separately, so each has its own counter starting at one. Two workers that started in the same millisecond had the same start time, and the first person each made got the same address.

**Fix.** The address includes the worker's index: `e2e-<run>-w<worker>-<n>@squared.test`. Two workers can no longer produce the same address, however they're timed.

**Lesson.** Running in parallel exposes anything that was only unique within one process. Make test data unique across workers on purpose: a timestamp alone isn't enough.
