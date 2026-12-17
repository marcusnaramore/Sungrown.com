# Customer service board (`/support/team/`)

Replaces the Asana "CSL : Customer Service Log". Staff sign in with the shared Google sign-in.

- **Columns:** New tickets, In progress, Resolved (last 30 days). Older resolved tickets live in **Archive** (searchable). **Dashboard** shows counts by issue type, month and store, and average days to close.
- **One owner per ticket.** The owner (or a Manager / Admin) moves it, edits it, accepts or dismisses suggestions, and hands it off. Everyone else signed in can comment and suggest a next step. Tickets with no owner can be picked up by anyone who isn't view only.
- **Where tickets come from:**
  - Buyer requests from `sungrown.com/support` (delivery, labels, billing, talk to my rep, something else), automatically.
  - Returns from the returns portal, automatically. The whole return is worked on its ticket: lines, review, approve or deny, information requests, pickup, destruction, records, payment, credit applied and the final outcome. Each action keeps the same server rules as before (owner approves up to $1,500, leadership above; destruction rules; Finance-only payment). The ticket's stage and owner follow the return; actions that email the store say so before saving.
  - **Credits ledger** (Finance, Sales, Returns, leadership): every return credit from the moment it is approved, with the outstanding total, credits unused 90+ days flagged **Check due**, and **Export for accounting (.csv)**. Finance records “credit applied” with the Cultivera order number, or “pay unused credit by check” with the check number; the buyer is emailed each time. The 90 days is `CREDIT_CHECK_DAYS` in `returns/catalog.mjs`. **Store credits are off in production until `CREDITS_ENABLED=true`** (waiting on the controller: Cultivera's QuickBooks export drops invoice credits). While off, stores can only choose check and Finance can only pay by check; the preview keeps credits on for demos.
  - `/admin/returns/` is now **Returns settings** (order data and stores, rep emails, email sender, report, rep-assisted intake). Old claim links (`/admin/returns/?claim=…`) open the ticket on the board.
  - Staff with **+ Add ticket**.
  - The old Asana log: **Import from Asana** (Admins). Upload the CSL Issue Tracker's Data tab (.xlsx or .csv) or an Asana CSV export. Re-running is safe: one ticket per Asana Task ID, and tickets already worked on the board are never overwritten. The export has no comments or attachments; those stay in Asana.
- **Data:** tables `support_tickets` and `support_events` in the shared D1 database (created automatically). Ticket numbers are `CS-1001` and up. Real tickets never go in this repository.
- **Code:** `support/core.mjs` (API at `/api/support/*`), `public/support/team/`. Tests: `tests/support.test.mjs`.
