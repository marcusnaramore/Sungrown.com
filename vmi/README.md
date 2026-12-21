# VMI workflow (`/vmi/team/` and `/vmi/order/`)

The weekly VMI cycle on sungrown.com: assign stores, attach the Order Assistant
recommendation and the Cultivera PO, send the proposal, remind buyers, collect
approvals, and key the buyer's changes into Cultivera.

`/vmi/` stays the public "How Sungrown VMI works" page.

## What lives where

| Piece | Location |
| --- | --- |
| Staff board | `public/vmi/team/` (Board, Due for approval, Reminders, To key in, Accounts) |
| Buyer order page | `public/vmi/order/` (opened from the private link in the email) |
| Shared styles | `public/vmi/app.css` (follows `STYLE.md`) |
| API | `vmi/core.mjs`, routed by `functions/api/vmi/[[path]].js` |
| Cultivera PO reader | `vmi/po.mjs` (reads the PO PDF's text; no PDF library) |
| Gmail sending | `vmi/mail.mjs` (same authorized sender as returns) |
| Tables | `vmi_orders`, `vmi_events`, `vmi_accounts`, `vmi_files` in `RETURNS_DB` (`migrations/0008_vmi.sql`; also created on first request) |
| Tests | `tests/vmi.test.mjs` (fictional data only) |

This repository is public. Store names, buyer emails, POs, prices and
recommendations are entered in the app and stored only in D1. Never commit them.

## The weekly cycle

1. **Board → Add a store** (or **Copy from 2 weeks ago** for biweekly stores).
   Stores paused under Accounts are skipped.
2. **Order page → step 1:** upload the Order Assistant CSV (dashboard → VMI →
   Order Assistant → pick the store → Download CSV). Optional, but it gives the
   buyer the "why these quantities" summary and the Recommended column.
3. **Step 2:** build the order in Cultivera, download the purchase order PDF,
   upload it. The app reads every line (product, units, price, discounts,
   order total). The buyer sees the PO, not the recommendation.
4. **Step 3–4:** check buyer emails and Cc, add an optional note, **Preview email**,
   **Send proposal**. The email carries the summary, the Thursday 2 PM PT
   Tuesday end-of-day approval target (Wednesday is late; last-minute changes
   close Thursday 2 PM PT, matching `/vmi/`), the PO PDF and a private link.
5. **Buyer** opens the link: **Approve all** in one click, or Approve / Adjust /
   Remove single lines (the original PO units are kept), add notes and comments,
   or skip the cycle with a reason.
6. **Reminders** tab, Wednesday and Thursday at 8:30 AM PT: **Send now** reaches
   only stores still open; nobody gets the same reminder twice. Wednesday's
   message tells the buyer the order is late (due Tuesday); Thursday is last call.
   The board marks open orders "Late" after Tuesday.
7. **To key in:** orders the buyer changed show the exact change list. Key it
   into Cultivera and click **Keyed into Cultivera**. Orders approved as proposed,
   and auto-approve stores, close on their own.

**Due for approval** is open to every signed-in Sungrown staff member, so the
weekly orders-due email only needs to cover non-VMI orders.

## Setup (Cloudflare Pages → Settings)

1. **Database:** `npx wrangler d1 migrations apply sungrown-returns-production --env production --remote`
   (optional; tables create themselves on first request).
2. **People:** add each VMI specialist to the `RETURNS_STAFF` secret with role
   `vmi`, using the Google account they sign in with (personal Gmail works):
   `"name@gmail.com": {"name": "Carlos", "role": "vmi"}`. Reps, managers and
   leadership already have access.
3. **Email (off until you turn it on):** set `VMI_EMAIL_ENABLED=true`.
   Optional: `VMI_FROM` (default `Sungrown VMI Team <vmi@sungrown.com>`),
   `VMI_REPLY_TO` (default `vmi@sungrown.com`), `VMI_PUBLIC_ORIGIN`
   (default: the site's own address). Mail goes through the sender mailbox
   authorized in the returns workspace. Gmail only sends "From" an address that
   mailbox may send as, so either add vmi@sungrown.com as a "Send mail as"
   alias on that mailbox, or leave `VMI_FROM` unset and rely on Reply-To.
   With email off, Send and Reminders still record everything and give you the
   buyer link to share.
4. **Accounts tab:** enter each store's buyer emails, Cc list, rep,
   auto-approve, pause dates and store rules once. New proposals use them.

## Not in this version

- No scheduled sending: reminders go out with the Send now button.
- No write-back to Cultivera (it has no API): changes are keyed by hand from the
  To key in list.
- "Use my adjustments for future proposals" is recorded on the approval, but
  shelf plans live in the dashboard, so updating them stays a manual step.

## Who can use it (Users page)

Access is managed at **/admin/users/** by Admins (see `staff/directory.mjs`).

- Any verified Google account on `STAFF_DOMAIN` (default `sungrown.com`) can sign in as **View only**: sees VMI orders and can comment. It then appears on the Users page.
- Admins give people **teams** (Sales, Marketing, Fulfillment, Returns, VMI Specialist, Finance) and a **level** (View only, Member, Manager / Director, Admin).
- VMI work (assign, build, send, remind) needs VMI Specialist, Sales, Manager / Director or Admin. Fulfillment can also mark orders keyed in.
- Returns is closed to Marketing, VMI Specialist and View only.
- `RETURNS_STAFF` still works as the starting and emergency list. Anyone there with `lead` always stays Admin.
- Turning someone off signs them out everywhere. Every change is logged on the page.

## Importing the plan from the lead engine

Board → **Import plan from lead engine** reads the `VMI Plan` tab (headers in row 1: Week, Proposal Monday, Store, Sungrown ID, VMI specialist, Lead value, Store rep, Lead type), previews it by week, then adds one entry per store + Proposal Monday. Stores already on the board are skipped (and get the lead value if they had none), so importing twice is safe.

Connect the sheet with one of these Cloudflare variables:
- `VMI_PLAN_SERVICE_ACCOUNT` (secret): the JSON key of a Google service account; share the sheet with its email as Viewer. Private.
- `VMI_PLAN_CSV_URL`: File → Share → Publish to web → VMI Plan → CSV. Anyone with that link can read the tab.
Without either, specialists can upload the tab as a CSV on the same screen.

## Sending proposals (December 2026)

- **Send it myself** (always available): creates the buyer link, records the proposal as sent, and shows the email ready for Gmail: Open Gmail (To, Cc, Subject filled), Copy email (keeps formatting), Download PO to attach. "Resend myself" issues a new link.
- **Send proposal** (shown when `VMI_EMAIL_ENABLED=true`): the site emails the buyer from vmi@sungrown.com with the PO attached.
- The Order Assistant upload step is hidden for now (`SHOW_RECOMMENDATION` in `public/vmi/team/team.js`); the code and data model stay.

## Buyer emails from the Master Sheet

Accounts → **Buyer emails from the Master Sheet** loads the `VMI Contact Database` tab (column "Included Stores" lists the exact store names each row covers, separated by ";", and is matched first) of the Master Store & Product Data Sheet (`VMI_CONTACTS_SHEET_ID`, `VMI_CONTACTS_TAB`; defaults to that sheet). Headers: Store Name, Email Notes (greeting), Response Fields (buyer emails), cc fields. "Update from the sheet" reads it with the site's Google service account (share the sheet with its email as Viewer); "Upload the tab as CSV" works without it.
Matching is forgiving: exact name, chain rows ("Apex Cannabis - All" covers every Apex store), a shared beginning ("Better Hashtag" for "Better Hashtag - Fremont"), or a close spelling, which is flagged. Emails typed on an order or under a store in Accounts always win. The panel lists stores on the board with no contact row.

## Sending from vmi@sungrown.com

1. Cloudflare: `RETURNS_MAIL_KEY` (64 hex characters) must be set; it encrypts the stored permission. `GOOGLE_CLIENT_ID`/`SECRET` are the same as sign-in.
2. Google Cloud, same OAuth client as sign-in: the consent screen must include the `gmail.send` scope and the Gmail API must be enabled. Redirect URI is unchanged (`/api/returns/auth/callback`).
3. An Admin opens VMI → Accounts → **Connect vmi@sungrown.com**, signs in to Google *as vmi@sungrown.com*, and allows sending. The permission is stored encrypted (`configuration` key `google_mail_vmi`). Then **Send me a test email**.
4. Set `VMI_EMAIL_ENABLED=true` and redeploy. Proposals and Wednesday/Thursday reminders then send from vmi@ (sent copies land in its Sent folder; replies go to vmi@).
Optional: `VMI_MAILBOX` (default vmi@sungrown.com), `VMI_FROM`, `VMI_REPLY_TO`.

## The six stages (December 14, 2026)

1 Ready to build (no PO yet) → 2 Order built (PO uploaded) → 3 Order sent (" · opened" once the buyer views it) → 4 Approval / edits received → 5 Approval / edits input to Cultivera → 6 Marked approved on Cultivera. Or **Cancelled** with a reason: buyer didn't respond, buyer does not see a need to replenish, buyer does not have current budget, or other (note required). Stored as `status` plus the `keyed` and `confirmed` marks; `stageOf()` in `vmi/core.mjs` turns them into the stage. Older "skipped" and "no response" orders read as Cancelled.

- Orders approved as proposed have nothing to input, so they go straight to step 5 and wait for step 6.
- **Buyer page** (Board and order page) opens `/vmi/order/#staff=<order id>`: the real buyer page, for a signed-in specialist, to enter an answer the buyer gave by phone or text. Approvals, edits, cancels and comments are recorded as "<specialist> (for <buyer>)". Viewing it doesn't count as the buyer opening it.
- "Approved by phone", "Skip cycle" and "No response" buttons are gone: use the buyer page, or Cancel with a reason.
- The **Cultivera** tab (was "To key in") lists step 4 orders to input (with the line changes) and step 5 orders to mark approved. Fulfillment can do both.

## Buyer sign-off, line notes, line totals (December 16, 2026)

- Approving on the buyer page needs a **signature**: typed full name (two words or more) and "I'm authorized to approve this order for <store>". Stored on `approval.signature` with time, IP (`cf-connecting-ip`), device, the addresses the link was sent to, order number, units, total and a fingerprint (SHA-256 of store, order number, final lines, signer and time). Staff see it on the order page; the buyer page shows only name and time. Staff entering an answer through **Buyer page** don't sign; it's recorded as entered by them.
- Any line can carry a note ("+ Add a note"), not just adjusted or removed lines. Approvals with notes stop at step 4 so someone reads them; notes show on the Cultivera tab.
- Each line shows its line total, with the original struck through when the buyer changes units. Adjust takes more or fewer units (up to 9,999), and increases show as "+N more".

## One buyer, several locations (December 18, 2026)

Orders in the same week with the same buyer email(s) form a group (`groupKey`). The Board lists groups; `#group/<key>` sends every built or sent location together: one email (or "Send it myself" draft) with all PO PDFs and one link, `/vmi/order/#g<token>`. The token's hash lives in `vmi_groups` (migration 0011) with the order ids and a 21-day expiry. On that page the buyer sees each location (its own normal order page, opened with `x-vmi-group` + `x-vmi-order`) and can **sign once to approve every open location**, keeping any edits already saved per location. Reminders for grouped orders go out once per group with a fresh group link. Sending a location on its own later takes it out of the group.

## Clear PO and finalized weeks (December 19, 2026)

- `order/:id/clearpo` removes the PO (and its stored PDF), clears saved buyer decisions and the send, and puts the order back to Ready to build. If it had been sent, the buyer link is revoked. Not allowed once approved.
- `week/finalize {week, cancelUnanswered}` stores `configuration['vmi_week_final:<week>']` and can cancel every order still at "Order sent" with "Buyer didn't respond". A finalized week refuses staff changes (assign, send, edit, reminders, group send) except comments and Cultivera steps 5 and 6, and refuses every buyer change. `week/reopen` (Admins and managers) removes the mark.
- Cancelled orders with a PO need cancelling in Cultivera: `order/:id/cultcancel` marks it (`cultCancelled`); `cultivera/cancels` lists the open ones from the last 8 weeks for the Cultivera tab. Allowed for Fulfillment and in finalized weeks.
