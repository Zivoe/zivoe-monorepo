# Zivoe Web

Domain language for the Zivoe web monorepo (dApp, landing, CMS). Terms are added as modules are named; prefer these words in code, commits, and discussion.

## Language

### Transaction monitoring

**Transaction Monitor**:
The module that watches Centrifuge investor transactions (deposits, redemption requests, redemption executions and claims) via the Centrifuge indexer, posts Telegram alerts, and fans out Receipt Mailer jobs — `apps/dapp/src/server/utils/centrifuge-tx-monitor.ts` behind `/api/monitor/centrifuge-transactions`. One indexer feed covers every spoke chain of the environment, so new Zivoe Vaults and chains join the alerts with no monitor changes.
_Avoid_: cron route, notification job

**Monitor Pass**:
One QStash-triggered, advisory-lock-serialized run of the Transaction Monitor: freshness guard over the indexer head → fetch events behind the Monitor Cursor (plus an overlap window) → dedupe against the Notified Ledger → Receipt Mailer fan-out → Telegram batch → record and advance the cursor. The fan-out precedes Telegram because it is the idempotent call of the two; the Telegram post sits last, right before the record, so a retry never repeats it for a publish failure. At-least-once end to end: a crash can repeat a message, never lose one.
_Avoid_: cron run, tick

**Monitor Cursor**:
A per-monitor epoch-milliseconds watermark in `monitor_cursor` marking event time processed up to. Only ever moves forward (a monotonic upsert guard — concurrent passes cannot rewind it), and its advance is clamped to the slowest active chain's indexed head, so a lagging chain's back-filled events can never fall behind the window. Replaced the retired pre-Centrifuge monitor's per-kind `(blockNumber, logIndex)` cursor: indexer rows order by `createdAt`, and block heights are not comparable across spoke chains.
_Avoid_: checkpoint, offset

**Notified Ledger**:
`transaction_notified` — one row per alerted on-chain event, keyed by the canonical event id (`scId:centrifugeId:txHash:type:account`; addresses and hashes lowercase). Makes overlap replays and retries free — an event recorded here is never alerted again, which is what turns the Monitor Pass's at-least-once delivery into once-only alerts in every case but a crash between send and record. The same id keys `transaction_email_sent`, whose per-(event, user) grain is the Receipt Mailer's own dedupe.
_Avoid_: dedupe table, sent log

**Receipt Mailer**:
The per-user email half of transaction monitoring: a Monitor Pass publishes one QStash job per (alertable event, linked user) — payloads self-contained and free of email addresses — consumed by `/api/email/transaction-receipt` behind `runReceiptMailer`. The mailer reads the recipient fresh from the user row, gates on the `transaction_receipts` preference, dedupes per (event, user) in `transaction_email_sent`, and sends the receipt templates in `apps/dapp/src/server/utils/emails`. Send precedes record, mirroring the Monitor Pass; Resend's 24-hour idempotency key eats the crash-window duplicate, and QStash's own dedup id holds for only ten minutes, so the `transaction_email_sent` row is the durable guard. The wallet→user link is self-reported at connect time, so receipts go to every linked user and read as wallet activity, not verified identity. An address an organization has linked also reaches every current member of that live organization, uncapped and first, in a version naming it (membership is checked again at delivery: someone who has left since gets the plain receipt if they connected the wallet themselves, otherwise nothing); someone who only connected the wallet gets the plain receipt, never the organization's name, and only those connections are capped at ten per event.
_Avoid_: email cron, notification job

### Organizations

**Verification subject**:
Whoever is being verified and owns addresses: a person or an organization (`verification_subject`, `kind`). Its id is the user's id for a person and the organization's id for an organization, and that id is the Persona reference id. A `kyc_verification` and a `wallet_link` belong to a subject; every onboarded person is one from their first profile row.
_Avoid_: account (a person's sign-in), entity

**Organization**:
A company investing through Zivoe: legal name, country of incorporation, members. Verified as a whole by KYB and owning its Linked addresses, independently of its members' own verifications. Name and country can be corrected until its first Inquiry, then are read-only (the team alone can change them). Soft-deleted by its last member: it leaves every list, its Decision stops counting and its addresses are asked to revoke, while its links stay for good.
_Avoid_: entity, company account, team (Zivoe's people)

**Member**:
A person who belongs to an organization (`organization_member`). All members can do the same: invite, resend, cancel, start or read its verification, link wallets. There are no roles. Any member but the last may leave, and any member may remove another: the same as their leaving, plus a record of who removed whom (`organization_member_removal`) and an email telling them, queued with the removal so a takeover is noticed. Ten organizations per person, fifty members per organization.
_Avoid_: admin, owner (an owner is who holds an address), seat

**Invitation**:
A request to join an organization, sent to an email address (`organization_invitation`), valid for seven days, sent at most three times in all and a minute apart; every send, a resend too, counts against the same rate limits, and whoever sent it last is its inviter (their leaving ends it). Only someone signed in with that verified address can see, accept or decline it; a visitor signs in first, with the address the link carries prefilled (in its fragment, `#email=`, which never reaches the server, leaves the URL as the page loads, before Sentry or PostHog start, and is scrubbed from the page-load timing they read; in the email and in "Copy invite link") and never checked against the invitation, anyone else signed in sees the invited address masked on the page (the link they followed holds it in full), its owner is told when it has expired, and unknown or ended invitations read the same. Waiting invitations are listed in Settings, in their own Invitations group, each linking to its page. A declined address may be invited again later, within the rate limits.
_Avoid_: join request, member invite link

**Starter**:
The member who started an organization's current Inquiry (`kyc_verification.started_by_user_id`). Only they can continue it, and only they get its status emails; everyone else sees its status in the app. If it expires on them, or they leave, any member starts a fresh one.
_Avoid_: owner, primary contact

### Verification (KYC and KYB)

**Verification**:
Persona checking a Verification subject before Zivoe whitelists its wallets, through one of two flows the subject's kind picks: KYC for a person, KYB for an organization. Both flows share one module (the Verification module), one record per subject and one Verification Status vocabulary; only how a Decision is reached differs. In code, a name covering both flows says `verification` (`apps/dapp/src/server/verification/`, `VerificationStatus`, `startVerification`), `kyc` marks what only the individual flow uses (`KycFlowConfig`) and `kyb` what only the organization flow uses (`KybFlowConfig`, `KYB_CASE_STATUS_SETS`). Storage and external names say `kyc` for both flows and stay that way, as do the code names that mirror them: the `kyc_verification` table and `kyc_status` enum (`kycVerification`, `kycStatusEnum`, `@zivoe/database/kyc`), the `/api/kyc/*`, `/api/email/kyc-status` and `/api/telegram/kyc` routes, the QStash schedules and job labels, the PostHog `kyc` flag (`isKycEnabled`), the `pnpm kyc:*` scripts with their e2e and operator files, and the Sentry messages.
_Avoid_: KYC as the name for both flows in prose (say verification), identity verification for an organization

**KYC**:
The individual flow: one Inquiry on the investor template (`PERSONA_TEMPLATE_ID`), decided by Persona's decisioning Workflows on the Inquiry itself; its status maps straight onto the Verification Status.
_Avoid_: identity check, ID verification

**KYB**:
The organization flow: a business Inquiry on the KYB template (`PERSONA_KYB_TEMPLATE_ID`), prefilled from the organization's Account details step, whose auto-created account must be of the Business type (`PERSONA_KYB_ACCOUNT_TYPE_ID`). Once it completes, a Persona Workflow opens a KYB Case, which gathers the owners' own inquiries and carries the Decision; until it does, the record sits at `submitted`, or at `pending_review` if Persona marks the business Inquiry for review. Its four `PERSONA_KYB_*` ids are required in every environment, like the individual flow's.
_Avoid_: business KYC, organization KYC

**KYB Case**:
The Persona case (on `PERSONA_KYB_CASE_TEMPLATE_ID`) that decides an organization. Its status is a template-defined string; `KYB_CASE_STATUS_SETS` sorts each into approved, declined, waiting on the organization's people (owners verifying) or waiting on the team. Approved and declined are the Decision; everything else is `pending_review`, with `caseWaitingOn` saying who it waits on, and a status outside every set is read as in review and reported as drift. The record keeps the case id, the raw status (for copy and digests only, never the access policy) and when that status was read on Persona's clock, so an older delivery or read never overwrites a newer one. Only the case decides: an approval or decline on the business Inquiry itself is dropped (`case_decides`) and alerted, and a business Inquiry that fails is terminal — no Workflow decides it, the team takes it from there. The Reconciliation Sweep re-reads an organization's case while it is in review and counts one waiting on its owners apart from the team's backlog.
_Avoid_: case resolution (Persona's `resolution` is always null; the decision is the status string), review case

**Verification module**:
The module behind Verification, both flows — `apps/dapp/src/server/verification/verification.ts`, nine operations (`getVerificationStatus`, `listNoDecisions`, `startVerification`, `receiveWebhook`, `reconcile`, `deliverNotification`, and the operator's `revoke`, `approveManually` and `resyncFromPersona`) over five injected ports (store, Persona API, Outbox, status email sender, operator messenger) and a clock — and one subject's verification record: Persona identifiers (the Inquiry, the account and, for an organization, its KYB Case), a Verification Status and timestamps. Exactly one record per subject (`kyc_verification`); absence means `not_started`, and the database refuses a stored `not_started`. It stores identifiers and a status only — never a name, document or image.
_Avoid_: KYC Verification (its name before KYB), KYC record, inquiry row, webhook handler (that is the thin route)

**Verification Status**:
The app's own status for a user, distinct from Persona's inquiry status: `not_started` · `in_progress` · `submitted` · `pending_review` · `approved` · `declined` · `failed` · `expired` · `manually_approved` · `revoked`. Mutable, not a one-way latch — an approval can be revoked. `submitted` is "the user finished, the decision has not arrived": with a decisioning Workflow it lasts seconds; without one, rows pile up there and the Reconciliation Sweep's alarm is how the team learns the Workflow was never configured. `failed` is transient in the same way: the Inquiry Failed Workflow decides it within seconds, and investors see it as processing. An organization differs on two: `pending_review` spans its whole KYB Case until the Decision, and `failed` is terminal.
_Avoid_: KYC state, inquiry status (Persona's), verified flag

**Inquiry**:
Persona's unit of work — one run of one person through the template, locked to the template version it was created on. The app stores its id and listens to its events; it never stores its contents. A user has at most one current Inquiry, and an older one's late events are ignored. An inquiry on any template but its flow's own (`PERSONA_TEMPLATE_ID` names the investor one, `PERSONA_KYB_TEMPLATE_ID` the business one) is never the user's Inquiry, whatever reference id it carries: its events are ignored and no re-read adopts it.
_Avoid_: verification session, KYC session

**Decision**:
The subset of Verification Status that answers "is this user verified": `approved` and `manually_approved` are yes, `declined` and `revoked` are no, everything else is not yet. An individual's comes from the Inquiry, an organization's from its KYB Case. The Decision gates nothing in the vault tabs — the Centrifuge whitelist does (see Vault Access). In code, `DECISION_STATUSES` holds only the Persona-made pair; the Human-owned pair is guarded on its own.
_Avoid_: outcome, result

**Vault Access**:
What decides whether the Deposit, Redeem and Pending tabs let a wallet act: the Centrifuge whitelist (and freeze) for that wallet on that chain, never the Verification Status. Whitelisting follows a yes Decision — the investor accepts the agreements and links the wallet on the Wallets step of `/verification` (see Linked address) and ops whitelists it — so a wallet that is not whitelisted keeps the form open and gets **Get whitelisted** (a link to `/verification`) as its action; a frozen wallet stays locked. See `docs/decisions/kyc-transaction-gate.md` for why the browser-side Transaction Gate was dropped.
_Avoid_: Transaction Gate (the dropped browser gate), KYC guard, verified-only mode

**Status Write Path**:
The single operation through which a Persona Inquiry, or an organization's KYB Case, becomes a Verification Status: map Persona's status, guard against regression (a Human-owned status is never overwritten, except by an operator's resync, which releases it; an event for a non-current Inquiry is ignored; a source timestamp older than `statusChangedAt` no-ops — a fetch compares at second granularity, since Persona's inquiry timestamps carry no milliseconds; a Decision is never replaced by a non-Decision from the same Inquiry), persist, and enqueue the notifications for the transition (inquiry, status, `statusChangedAt`), which `deliverNotification` checks against the record before sending. Webhooks, the Reconciliation Sweep and a start's re-read all go through it; a start's own resume and create write the record directly, under the same store guard. The Human-owned rule is enforced by the store itself, so a write already in flight when an operator revokes cannot undo the revocation.
_Avoid_: webhook handler, status update, sync

**Start read**:
A start (`startVerification`) re-reads the user's newest Inquiry from Persona through the Status Write Path whenever the record is non-terminal or missing, however recently it was synced: the policy must see the present. Page reads never call Persona — they answer from the record, and webhooks and the Reconciliation Sweep keep it honest.
_Avoid_: lazy refresh, staleness check

**Reconciliation Sweep**:
The scheduled pass (`reconcile`, every 15 minutes) that re-reads stale non-terminal records from Persona through the Status Write Path on three horizons — `submitted` and `failed` for seven days (an organization's `submitted` only, since its `failed` is terminal), `pending_review` hourly for 90 days, `in_progress` and `expired` for a day — and every Decision every six hours for as long as it stands, so a reviewer's reversal whose webhook was lost still lands (an individual's through its own inquiry, never a follow-up; at most 50 a sweep, after every record waiting on someone), and reports rows still waiting on a decision past the alert threshold as stuck. The safety net for a lost webhook and the alarm for a missing decisioning Workflow. Idempotent: nothing changed → nothing written, nothing sent.
_Avoid_: cron, backfill, poller

**Outbox**:
The port through which the Status Write Path and a start hand notifications to QStash: one job per notification to the receiver route for its channel, enqueued before the record is persisted so a failed persist is retried rather than silently unnotified. The receiver routes are transport only: each hands its job back to `deliverNotification`, which re-reads the record, skips a job it has moved past, asks for a retry of one it has not caught up with, and sends through the channel port for the job's kind.
_Avoid_: queue, mailer

**Operator message**:
The Telegram line the Persona Telegram channel (`TELEGRAM_PERSONA_CHAT_ID`, shared by both flows — the header says KYC or KYB by account type — and separate from the sign-up channel) gets for each lifecycle move in `VERIFICATION_OPERATOR_STATUSES`, including every start and resume the server performs; a Continue that reuses the session token its tab stored never reaches the server and is not announced. A feed, not a queue — nothing waits on a reply.
_Avoid_: alert, ping (in prose), notification (that is the email too)

**Drift check**:
The module (`createPersonaDriftCheck` in `webhook-drift.ts`, wired next to the Verification module over the same Persona adapter) that reads Persona's registered webhook and the latest published version of each flow's template, and reports any difference from what the code handles and pins. `/api/kyc/webhook-drift` runs it daily and turns the report into the cron check-in and the captures. It sees the silence a lost subscription produces, which no delivery can.
_Avoid_: config audit, health check

**Human-owned status**:
`manually_approved` and `revoked`. Only a human sets them and only a human clears them; the Status Write Path never overwrites one, so everything Persona sends meanwhile is dropped. An operator sets `revoked` with `pnpm kyc:operator revoke` and `manually_approved` with `pnpm kyc:operator approve`, and clears either with `pnpm kyc:operator resync` (all three run in `/api/kyc/operator`, published through QStash, and answer in the Persona Telegram channel). Clearing is always a re-read: the record becomes what Persona holds now. `manually_approved` is for a user Persona never decides — an organization after its business Inquiry failed, or an investor verified before Persona; an individual with an Inquiry is decided in Persona, so the record keeps hearing it.
_Avoid_: admin override, manual status

**Account switcher**:
The "Verifying as" card at the top of `/verification`'s rail, on every step: who is being verified (the person, "Individual account · KYC", or one of their organizations, "Organization · KYB") and a menu to switch between them or create an organization in a dialog. The selection lives in the URL (`?subject=<id>` for an organization), read against the viewer's own list; plain `/verification` is the person themselves, so their pages have one URL. Disabled only while a start is in flight; leaving an open Persona form is like a refresh, and Persona keeps the progress. The only place on `/verification` to change who is verified.
_Avoid_: picker, account selector, profile menu (the avatar menu is the dashboard's)

**Account details step**:
The first of the four steps on `/verification`, ahead of the Persona flow, the Agreements step and Wallets: the details of whoever the Account switcher has selected. A person's are legal first name, legal last name and country of residence, with the email locked (onboarding asks for a first and last name); an organization's are its legal name and country of incorporation (the creator's job title is asked only where an organization is created, for ops, and never reaches Persona). Editable only while that subject can still start (`canStart`) and read-only after, since Persona holds what was submitted. A subject that can still start opens here, and stays here while it lacks a real country; Continue saves and moves on through the URL (`&step=identity`), and Back from the Persona step returns (`&step=details`). Once the subject has a yes Decision it never opens again: no rail link, and `?step=` is ignored. The page has a shell of its own, the step rail and Exit, and none of the dashboard's navigation.
_Avoid_: KYC form, profile page (a step, not a destination), account settings, Investor Profile step (its old name)

**Agreements step**:
The third step on `/verification`, between the Persona flow and Wallets: the agreements in force (Master Lending Agreement, Confidential Offering Memorandum, Offering Supplement) and one checkbox. Shown once the selected subject has a yes Decision and until the viewer has an Agreement acceptance for `LATEST_AGREEMENTS_VERSION`; a person accepts for themselves, so one acceptance covers their own verification and every organization they act for, and the step shows as done for each. Continue records it and the page refreshes onto Wallets; pressed with the box unticked it says so under the box and focuses it. No Back, and no rail link to any earlier step: a yes Decision is final. The Persona step before it opens on a "Prepare your documents" checklist whose items turn on a person or an organization and on U.S. (the United States and its territories) or not, by country of residence or of incorporation; Start and Continue start nothing until every item is ticked: pressed early, they mark the unticked items, say so and focus the first. The ticks are not kept. The PDFs are public files in the dapp's `public/documents/`, open to anyone: the agreements in one folder per published version (`agreements/<date>/`, never edited once published), the U.S. accreditation letter template and the list of other documents proving accreditation, which the checklist links on their own (nobody accepts them). The document titles are their legal names and the checklist's words ("entity" among them) are the business owner's, so the bans on "offering" and "entity" elsewhere in this glossary do not apply to them.
_Avoid_: terms (the terms are accepted on `/terms`, per user and versioned)

**Agreement acceptance**:
An `agreement_acceptance` row: a person accepted a version of the agreements, and when. One per person per version, never updated or deleted by the app, so the table is the record of who accepted which version; a repeat writes nothing. Deleting the user deletes their rows, as with the terms; one who signed a wallet link cannot be deleted, and the link keeps its version. Personal, not per subject: it covers every account the person acts for, and each member of an organization accepts on their own. Written by the Agreements step and by `/agreements`, for the version the page showed (a version a deploy replaced meanwhile is refused). Required for the version in force by the Agreements gate and by the wallet-link actions (`agreements_required`), and a Linked address records the version its signer had accepted (`agreements_version`). Starting a Persona inquiry does not ask for one.

**Agreements gate**:
The dapp's last required step, after the terms and onboarding (`getRequiredStep`): anyone who acts for an approved account (their own, or a live organization's, with a yes Decision) and has no Agreement acceptance for `LATEST_AGREEMENTS_VERSION` is sent to `/agreements` on every page, and handed back once they accept: to the page that sent them when sign-in, Lighthouse, an invitation or `/verification` named it, otherwise to the dashboard. That is a member of an approved organization who never accepted, and everyone again each time a deploy publishes a new version; anyone who acts for no approved account is never held, whatever they accepted. The read is local and runs with the terms and onboarding reads. The verification actions and `/api/kyc/start` check `getOnboardingStep` (the terms and onboarding only), and `/verification` checks the same two itself, so someone yet to accept can still verify another account. It holds the dapp only: a whitelisted address stays whitelisted across a new version, and an owner approved again after one has its address restored without a new acceptance (the Whitelist request shows the version the link was made under).
_Avoid_: terms gate (the terms are `/terms`), re-sign

### Wallet link

**Linked address**:
A wallet address an approved Verification subject has proven control of — a `wallet_link` row with status `linked`, created by the Wallets step of `/verification` (`apps/dapp/src/server/wallet-link/`) once the Ownership proof verifies — which makes that subject the address's owner for good. An organization's is signed by one member, recorded in `signed_by_user_id`, and belongs to the organization, not to them. Linking needs the signer's Agreement acceptance of the version in force, and the row keeps that version (`agreements_version`). One owner per address, held by Postgres: a unique index on the address where `linked`, and a trigger that refuses deleting a signed row (so its owner cannot be deleted either), moving it out of `linked`, or changing its owner, signer, address, proof or agreements version. Nobody else can link it — not after a decline, a revoke or a freeze; another account is refused before it signs (`linked_elsewhere`) — and the investor cannot remove it (they write to the team). Who holds the keys can still deposit without an account; a link is about accounts, not keys. The owner's Decision drives the whitelist instead of ending the link: the row remembers what ops was last asked (`ops_request`, whitelist or revoke, with a version bumped on each change), and the wallet-link reconcile (every 15 minutes, and at once when a write crosses the yes boundary) asks ops to revoke — a freeze — when a yes ends (a decline, an operator's revoke, a reopened KYB case) and to restore — no new signature — when it comes back, after Chainalysis screens the address again. The Wallets step shows the connected wallet alone: the account's own (whitelisted, pending, restoring, or held while not approved), another account's (nothing to sign, write to the team), or nobody's (sign; on an already-whitelisted wallet, "Link to your account"). Whether the address is whitelisted is always read from the chain, never from the row. Nothing in the app corrects a mistaken link or deletes an owner: an erasure request is met by anonymizing the user's details (the row keeps only an address and a signature), and a correction is a by-hand change by the database owner until an audited ops-only release exists. Every Linked address also exists in `wallet_connection` for the person who signed, guaranteed by the write that links it; `wallet_connection` stays many accounts to one address.
_Avoid_: verified wallet, whitelisted address (that is the chain's fact), connected wallet (the Dynamic session)

**Wallet link challenge**:
The EIP-712 message the server issues for one (user, address): the statement, the account's id (never the email: a Safe keeps every message it signs in the public Safe Transaction Service), the wallet, a random nonce, issue and expiry (24 hours), in a domain whose chain id is the wallet's current chain and no verifying contract. Deterministic for its lifetime — a re-issue inside the window returns the identical payload — so a Safe whose co-signers finished later hands back the stored signature on the next click; a different chain is a different domain and re-issues. Stored verbatim in `typed_data` and rebuilt from the row at completion, never trusted from the client.
_Avoid_: nonce (one field of it), SIWE message

**Ownership proof**:
A Wallet link challenge plus the signature over it, verified with viem's contract-aware `verifyTypedData` on the chain the message names — an EOA by recovery, a deployed smart wallet by EIP-1271, a counterfactual one by ERC-6492, in one call. Signature-only: free, moves nothing, and independently checkable from the row alone. Chainalysis screens the address before the challenge and again at completion; High or Severe leaves no row.
_Avoid_: on-chain proof, verification transaction

**Whitelist request**:
The Telegram line the wallet-link channel (`TELEGRAM_WALLET_LINK_CHAT_ID`) gets when ops should admit a Linked address: when it is linked (reason "new link"), and when its owner is a yes again after a revoke (reason "approved again" — unfreeze where frozen, no new signature). User, address, wallet and signing chain, the agreements version the link was made under, and where the address stands on the whitelist at delivery (the request is for every live chain; neither the chains nor the share class are listed). Sent through the Outbox (`/api/telegram/wallet-link`), enqueued before the row moves and matched on `ops_request_version` at delivery: a job the row has not reached is retried, one it has moved past skipped, and a failed write loses nothing. Delivery is at least once: a retry after a send whose answer was lost repeats the line. Each request is numbered per address (`#<version>`) and supersedes every lower number, which ops may not have acted on — by number, not by arrival; delivery re-reads the row just before sending, so a request overtaken meanwhile is dropped. Sent whatever the chain shows (a new link to an address already whitelisted says so); when the owner is no longer a yes at delivery it is not sent, and the row moves to a revoke there and then, so an approval again always asks to restore anew. Ops whitelists on Centrifuge by hand; the reconcile notices, stamps `whitelist_observed_at` and emails the investor once per request. Still not whitelisted everywhere, it is reported in the daily digest (09:00 UTC) on days 3, 7, 14 and 30 after it was made, then no more; one whitelisted since and no longer is listed every day.
_Avoid_: whitelist job, notification (that is the email)

**Revoke request**:
The Whitelist request's counterpart when the reconcile finds a Linked address's owner no longer a yes: same channel, same Outbox, matched on `ops_request_version`, carrying the reason (the owner's status) and "linked since". A revoke is a freeze on Centrifuge (membership cannot be backdated), done by hand; the link stays, so the owner approved again gets a Whitelist request to lift it. Numbered and sent like a Whitelist request, whatever the chain shows (for an address that every chain reads as no member when sent, it says there is nothing to freeze unless it was admitted since); other accounts that connected the address play no part, since only the owner's proof counts. Followed up: the daily digest lists every address asked to revoke that a chain reads as still admitted, even when another chain did not answer, every day until it is not.
_Avoid_: unlink, revocation (the Verification Status word)

### Client transactions

**Transaction Hook**:
A client module that drives one on-chain transaction through the shared lifecycle — guards → simulate → send → receipt toast → transaction dialog → refetches — via a declarative config. The lifecycle itself lives in `useTxLifecycle`; two drivers supply receipt acquisition: `useTx` for direct viem contract calls (approve) and `useCentrifugeTx` for Centrifuge SDK actions (deposit, request redeem, cancel redeem, claim redeem, claim returned shares). The lifecycle also counts in-flight mutations app-wide (`pendingTxCountAtom`, read through `useIsAnyTxPending`): every write shares one wallet and, for Centrifuge actions, one SDK signer lock, so a control offering a write waits out every other — wherever it was started, and across the Earn box's tab switches.
_Avoid_: mutation hook (server-action mutations are not Transaction Hooks)

### Zivoe Vaults and redemptions

**Zivoe Vault**:
One Centrifuge share class exposed as a product page at `/vaults/<slug>`, described by the registry in `apps/dapp/src/zivoe-vaults`. Code spells the concept `ZivoeVault`/`zivoeVault`/`zivoe-vault` — never a bare `vault`, and never the retired names. In user-facing copy it is a plain "vault"/"Vaults": always this concept, without saying Zivoe, and copy never says "Centrifuge vault". The route folder `apps/dapp/src/app/(dashboard)/vaults/` carries the unqualified word because that folder name _is_ the public URL; the listing itself is `/`, and the bare `/vaults` prefix only redirects there. Centrifuge's model is Pool > Share Class > Vault: a pool holds N share classes (each with its own share token, price, NAV and yield history), and a Centrifuge Vault is one share class instantiated on one chain for one deposit asset — so a route is keyed by share class, not by Centrifuge Vault, and one Zivoe Vault accepting a second stablecoin or a second chain stays one Zivoe Vault.
_Avoid_: offering (the retired name — "offer"/"offering" must not reappear in identifiers, file names, comments or copy), opportunity (the pre-Centrifuge name), product; bare `vault` in code; Centrifuge vault in user-facing copy

**Centrifuge Vault**:
Centrifuge's own, narrower vault: one share class instantiated on one chain for one deposit asset, plus the on-chain address it lives at. Code NEVER says a bare `vault` — every identifier, file name and comment spells the sense out: `getCentrifugeVault`, `centrifugeVaultAddress`, `readCentrifugeVaultCapacity`, `CentrifugeVaultEntity`, `centrifuge-vault-receipt.ts`. Kept verbatim as exceptions: Centrifuge's own proper nouns (the SDK's `pool.vault()`, `ABI.VaultRouter`, the `VaultNotLinked` protocol error, `CentrifugeChainDeployment.vaultRouter` naming the VaultRouter contract) and the `'VAULT_CAPACITY'` cache string, which is already namespaced under `'CENTRIFUGE'`. To tell the senses apart: if it has an address, a chain or a deposit asset, it is a Centrifuge vault; if it has a slug, a page or a reader, it is a Zivoe Vault. One Zivoe Vault owns one Centrifuge vault per Deposit Asset per chain — several on a chain that accepts several stablecoins — and every Centrifuge-vault-scoped cache key (capacity, deposit preview, Redemption Position) and the vault memo carry the lowercased vault address beside the chain, so two vaults on one chain never share an entry. Investor access is the exception: a share-token fact, keyed per chain. User-facing copy names neither sense.
_Avoid_: a bare `vault` in identifiers, file names or code prose — qualify every occurrence

**Environment**:
One whole Centrifuge protocol universe — one hub, one SDK environment flag, one indexer covering every chain in it: `mainnet` or `testnet`. A deployment lives in exactly one environment, and hub-level facts (pool ids, share-class ids, Token Price, NAV) are identical across all of its chains.
_Avoid_: network (the retired term that meant both this and Chain)

**Chain**:
One spoke network inside an Environment (`ethereum`, `pharos`, `base`, `arbitrum`, `avalanche`, `optimism`, `hyperliquid`, `xlayer`, `bnb`, `monad`, `arc`, `sepolia`, `base-sepolia`) where token instances and vaults can be deployed. On mainnet only `ethereum` has a live vault for now; the others stay defined (with their display, timing and gas-token facts) so their vaults can come back by adding catalog entries. Wallet balances, whitelist membership and the share token are chain-scoped; vaults, capacity and Redemption Positions are scoped one level finer, to the Centrifuge Vault (chain × Deposit Asset). The deployment's environment comes from `NEXT_PUBLIC_CHAIN_ENV` (NODE*ENV-style: testnet for development/previews, mainnet for production); a chain is active (offered to the wallet, the SDK and the whitelist checks) only where some share class is live on it, per-chain availability being the Share Class Catalog's per-chain `status` (`staged` | `live`), and every chain-scoped query key carries the chain (vault-scoped ones carry the vault address too).
\_Avoid*: network (ambiguous)

**Share Class Catalog**:
The shared serializable record of every Centrifuge share class Zivoe integrates (`packages/centrifuge-indexer/src/share-classes.ts`, with chain facts beside it in `chains.ts`): symbol, decimals, and per-environment hub identity (pool id, scId) with per-chain token instances, each carrying a `status` of `staged` (no addresses, by construction) or `live` — a live entry names the share token and its `centrifugeVaults`, a non-empty list of `{ address, asset }` — one Centrifuge Vault per Deposit Asset the class accepts on that chain, the first being the chain's default. It guards its own uniqueness at import (symbols, ids, and no chain entry naming an asset, a symbol or a vault twice). The single source both apps derive share-class identity from: `listShareClassChainIdentities` resolves every vault on a chain (its first entry the chain's default), `getShareClassChainIdentity` one of them by asset address — the asset is required, so an event whose asset is unknown can never fall through to the default. `pnpm centrifuge:verify` checks every live vault against the chain, the SDK and the indexer before a deploy.
_Avoid_: manifest (an undocumented synonym — say catalog), config (that is the dApp's environment singleton, `CENTRIFUGE_ENV`), token list

**Deposit Asset**:
The stablecoin one Centrifuge Vault accepts, authored beside that vault's address in the Share Class Catalog's `centrifugeVaults` list as `asset: { address, symbol, decimals, approval?, onChainSymbol? }` (type `DepositAsset`) and carried onto the Transaction Identity as `centrifugeVault.asset`. `symbol` is the product's name for the coin (one `USDT` for Tether's USDT, USDT0 and USDt); `onChainSymbol` names the contract's own `symbol()` where it differs (`USD₮0`), read by `pnpm centrifuge:verify` alone; `approval: 'legacy'` marks a token whose `approve` refuses a non-zero → non-zero change (Ethereum-mainnet USDT), which the approve step zeroes first. Scale is a fact of that token, not of the symbol — Circle-native USDC is 6 decimals, BNB Smart Chain's Binance-Peg USDC is 18 — so nothing may assume a scale: flows, hooks, alerts and receipts all read it off the identity or the catalog, `sharesToDepositAsset` takes it as input, and `DepositAssetSymbol` derives the display maps' key union (so a new stablecoin in the catalog fails the build until it has an icon and a name). A chain accepting several is several vaults in its list; the deposit tab lists them under the chain, the redeem tab offers them as the Payout Asset. Indexer events carry the asset's address (`assetAddress`) so alerts and receipts resolve WHICH vault an event belongs to, never guessing a scale; an event whose asset the catalog cannot place on its chain is still alerted and mailed without an amount, and reported to Sentry as an operations gap.
_Avoid_: USDC as a synonym (it is one Deposit Asset), a global decimals constant, `usdc` as an identifier for the asset

**Share-Class Key**:
The Share Class Catalog key naming one class (e.g. `zSMB`) — the share-class dimension of query keys, caches, and Centrifuge Vault resolution. It travels as a plain string through providers and caches; `getShareClassIdentity` is the runtime trust boundary that validates it.
_Avoid_: scId (the on-chain id), symbol

**Zivoe Vault Module**:
One Zivoe Vault's registration in the dApp — identity (slug, Share-Class Key; per-chain addresses live in the Share Class Catalog) plus presentation (logo, copy, details, documents), e.g. `apps/dapp/src/zivoe-vaults/zsmb.tsx`. Listed in `REGISTERED_ZIVOE_VAULTS`, whose mapped `satisfies` makes key/module agreement and "one module per catalog entry" compile errors; slug shape and uniqueness are the registry lint in the dApp test suite.
_Avoid_: vault config, offering module (retired)

**Transaction Identity**:
What a flow hands every Centrifuge Transaction Hook: `{ zivoeVaultSlug, centrifugeVault }`, the resolved catalog identity joined with ONE of the share class's Centrifuge Vaults (addresses from the Share Class Catalog) via `resolveTransactionIdentity(zivoeVault, chain, assetAddress?)` — the chain AND the Deposit Asset are part of the identity. The page receives one identity per vault (`resolveZivoeVaultIdentities`); the flows' selection is the shared chain (`useSelectedChain`) narrowed to a per-tab vault (`useSelectedIdentity({ tab })`, remembered per Zivoe Vault and chain so a choice on one page never leaks to another). The pickers take the page's identities and hand one back — `DepositAssetPicker` and `PayoutAssetSelector` an identity, `ShareChainSelector` a chain — owning their rows, balances and ordering. The Centrifuge module never imports the registry — it trusts the identity it is handed, which keeps the test fixture class unregisterable.
_Avoid_: vault context

**NAV**:
Net Asset Value: the user-facing name for a share class's value — Token Price × total issuance. Displayed as the full dollar amount truncated to whole dollars; only the chart Y axis keeps the compact k/M form. Internals and the indexer use `nav`/`navD18` too, so the term stays consistent from data through presentation.
_Avoid_: alternate names for this metric

**Token Price**:
The user-facing name for the share token's price, shown truncated to at most four decimals (trailing zeros trimmed, two-decimal minimum). Internals deliberately keep `sharePrice`/`sharePriceD18`, matching the SDK and indexer vocabulary — do not rename them.
_Avoid_: Share Price in user-facing copy

**Redemption Position**:
A wallet's in-flight redemption state in ONE Centrifuge Vault: pending shares awaiting fulfillment, claimable Deposit Asset proceeds from fulfilled requests, Returned Shares from cancellations, and any Unfunded Claim. Per vault, not per chain — Centrifuge keys `investments[vault][investor]`, and the SDK's cancel and claim act on one vault — so a chain with two stablecoins can hold two positions for one wallet. The Requests tab lists every position of the wallet across chains and coins, one collapsible group per chain, its strips rendered once per vault (`RedemptionPositionStrips`) and labelled by coin where a chain has several; each strip's action offers the network switch while the wallet sits on another chain. The redeem tab keeps only the request form, plus a one-line banner when a Cancellation Processing pauses requests into the payout vault.
_Avoid_: withdrawal, exit

**Payout Asset**:
The Deposit Asset a redemption request is denominated in — the Centrifuge Vault it enters and the stablecoin its proceeds arrive as. Chosen on the redeem tab's Estimated receive row (`PayoutAssetSelector`) where the chain has several vaults; the redeemed share balance itself is one number per chain whatever the payout. A Cancellation Processing locks requests into the vault being unwound only. Any holder may exit into any Payout Asset the class accepts on the chain — a protocol fact, and a deliberate product choice.
_Avoid_: output token, redeem currency

**Returned Shares**:
Share tokens handed back by a redemption cancellation — the `claimableCancelRedeemShares` bucket, per share class. The SDK's aggregate claim empties this bucket first, so Returned Shares must be claimed before claiming redemption proceeds.
_Avoid_: refunded shares, cancelled shares

**Cancellation Processing**:
The window after a cancel request while the hub unwinds it (`hasPendingCancelRedeemRequest`). The redeem form locks — a new request would revert on-chain until the unwind lands.
_Avoid_: pending cancel (ambiguous with a pending redeem request)

**Split Outcome**:
A Redemption Position holding both claimable proceeds and Returned Shares at once — a cancellation landed after partial fulfillment. The UI gates the proceeds claim behind the Returned Shares claim.
_Avoid_: partial cancel

**Unfunded Claim**:
A settled redemption on a chain whose pool escrow is reserved beyond its holdings for the share class: the amount is owed regardless of the wallet's own admission or freeze, but the SDK zeroes every claim on that spoke, so it reads like no position at all. An operations gap (liquidity never moved to the spoke), never something the investor can act on — the redeem tab names it ("approved, awaiting liquidity on <chain>") with no claim control. A wallet no longer whitelisted still collects it once funded — the FullRestrictions hook every zSMB instance uses exempts a redeem claim from the memberlist (a FreelyTransferable hook would not); only a freeze blocks the claim too.
_Avoid_: hidden claim, stuck redemption

### Lighthouse access

**Lighthouse Pass**:
The signed `lighthouse-pass` cookie that lets its holder view Lighthouse (`lighthouse.zivoe.com`), which has no sign-in of its own. `/api/lighthouse/pass` issues it to a signed-in, onboarded user for one hour on `Domain=zivoe.com`, and sign-out clears it — `apps/dapp/src/server/utils/lighthouse-pass.ts`. Lighthouse verifies it alone with the shared `LIGHTHOUSE_PASS_SECRET`. It names nobody and grants nothing in the dApp, which is why the better-auth session cookies stay host-only. Unrelated to a Monitor Pass.
_Avoid_: Lighthouse session, Lighthouse token

## Example dialogue

> **Dev**: The transactions channel missed a deposit yesterday.
> **Expert**: Did a Monitor Pass fail, or did the Monitor Cursor skip past it?
> **Dev**: The pass failed at the Telegram send, so nothing was recorded in the Notified Ledger and the cursor never advanced — the next pass picked the event up again.
> **Expert**: Right, that's the design: a pass only records and moves the cursor after the send succeeded, and the ledger is what keeps the replay from alerting twice. If we ever need to watch a new event type, that's widening the indexer boundary and the ledger enum together, not a new cron route.

> **Dev**: The zSMB vault is throwing on Sepolia.
> **Expert**: Which one — the Vault, or the Centrifuge Vault behind it?
> **Dev**: The vault address in the catalog's `centrifugeVaults` list for zsmb on sepolia. The SDK resolved a different one than we assert against.
> **Expert**: Then it's the Centrifuge Vault, and the fix is the Share Class Catalog's chain entry, not the page. The Zivoe Vault is fine — same share class, same slug, same URL, and nothing the user reads changes.
