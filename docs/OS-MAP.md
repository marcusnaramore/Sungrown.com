# Sungrown.com OS map

The central file for every chat and person building on sungrown.com. It covers what exists today, how it fits together, and the rules every build follows. Read it before starting work. Update it in the same change whenever you add or rename a tool.

Last updated: December 26, 2026.

## What sungrown.com is

There are two halves on one site and in one codebase:

- **Public site.** These are the brand pages that replaced Squarespace: home, about, resources, moodlist, partners and support.
- **Staff tools (the "OS").** These are internal apps behind Google sign-in. They are growing into the replacement for Pipedrive, Asana and spreadsheet workflows. The long-term plan lives on Marcus's whiteboard. This file records what is built.

**Codebase:** GitHub `marcusnaramore/Sungrown.com` (public repo, so real data never goes in it).
**Hosting:** Cloudflare Pages. Every push to `main` deploys automatically in about 2 minutes.
**Database:** one Cloudflare D1 database, bound as `RETURNS_DB` and shared by all tools.

## The tools

| Tool | Web address | Who uses it | Code | Docs |
|---|---|---|---|---|
| Public site | `/`, `/about`, `/resources`, `/moodlist` | Everyone | `public/` | `README.md` |
| Preferred Partner Program | `/partners/` | Retail partners and prospects | `public/partners/` | (none yet) |
| Support hub | `/support/` | Retail partners. Returns is built in. | `public/support/` | (none yet) |
| Returns (partner side) | `/returns/` | Retail partners filing returns | `public/returns/`, `returns/` | `README.md`, `returns/LAUNCH.md` |
| Returns (staff side) | `/admin/returns/` | Sales, Returns Team, Fulfillment, Finance, Admins | `public/admin/returns/`, `returns/core.mjs` | `README.md` |
| Customer service board | `/support/team/` | Everyone signed in. Replaces the Asana CSL log. | `support/`, `public/support/team/` | `support/README.md` |
| Brand asset portal | `/brandassets/` (old `/brand-assets/` redirects) | Retail partners (shared password) | `brand-assets/`, `public/brandassets/` | `README.md` |
| Academy | `/academy/` | Sales reps (learners), managers | `academy/`, `public/academy/` | `academy/README.md` |
| VMI team | `/vmi/team/` | VMI Specialists, everyone can view | `vmi/`, `public/vmi/team/` | `vmi/README.md`; how-to: `public/vmi/team/help.md` (Help tab) |
| VMI buyer page | `/vmi/order/` (private link per order) | Store buyers approving VMI orders | `public/vmi/order/` | `vmi/README.md` |
| Users | `/admin/users/` | Admins | `staff/`, `public/admin/users/` | `vmi/README.md` (Users section) |
| CRM (Pipedrive replacement) | `/crm/` | Sales team, managers; everyone signed in can view | `crm/`, `public/crm/` | `crm/README.md` |
| Performance (scorecards, goals, meetings) | `/performance/` | Sales, marketing, leadership; everyone signed in can view region scorecards | `performance/`, `public/performance/` | `performance/README.md`; how-to: Help tab |

Every staff tool's server code answers under `/api/<tool>/...` (`functions/api/<tool>/`). **A new tool's API path must be added to `public/_routes.json`.** If it's missing, the API returns "page not found" in production even though it works locally. (This happened at the VMI and Users launch.)

## Sign-in, people and permissions

- **One Google sign-in for all staff tools**, shared by Returns, Academy, VMI, Users and the customer service board (code in `returns/core.mjs`). Allowed return paths after sign-in: `/admin/returns/`, `/academy/`, `/vmi/team/`, `/admin/users/`, `/support/team/`, `/crm/`, `/performance/`. Add new tools to `SIGNIN_DESTINATIONS`.
- **Who can sign in:**
  1. Anyone with a verified Sungrown Google account (`@sungrown.com`, checked against Google's workspace domain) gets in as **View only**.
  2. People added on the **Users page** get teams and a level.
  3. The `RETURNS_STAFF` secret in Cloudflare is the starting and emergency list. Anyone there as `lead` always stays Admin.
- **Teams:** Sales Team, Marketing Team, Fulfillment Team, Returns Team, VMI Specialist, Finance. One person can be on several.
- **Levels:** View only, Member, Manager / Director, Admin.
- **What they unlock:** `staff/directory.mjs` turns teams and level into the permission names the apps check:

| Team or level | Permission name | Returns | VMI | Academy | CRM |
|---|---|---|---|---|---|
| Sales Team | `rep` | see claims, log returns, credits | full VMI work | learner | work deals and activities |
| Marketing Team | `marketing` | none | view + comment | | view |
| Fulfillment Team | `fulfillment` | view claims | view, comment, Cultivera steps 5 and 6 | | view |
| Returns Team | `owner` | owns claims and pickups | view + comment | | view |
| VMI Specialist | `vmi` | none | full VMI work | | view |
| Finance | `finance` | payments, credits, reports | view + comment | | view |
| Manager / Director | `manager` | (team's access) | full VMI work | team progress | everything, plus imports and the lead engine |
| Admin | `lead` | everything | everything | everything, plus Users page | everything |
| View only | `view` | none | view + comment | | view |

**Performance:** everyone signed in can view region and team scorecards. People type on the region they cover (Marketing Team: the marketing scorecards). `manager` on the Sales or Marketing team, and `lead`, approve goals and rocks and change measures. Leadership numbers are sent only to `lead` and people an Admin gives access in Settings; cash, labor and profit need the higher of the two access levels. One-on-ones are visible to their two people and the owner named in the setup file.

**Customer service board:** everyone signed in sees every ticket and can comment and suggest next steps. A ticket's owner moves and edits it; anyone except View only can pick up a ticket with no owner. `manager` and `lead` can reassign and move anything. Only `lead` can run the Asana import.

New tools should check permissions with these names and add a row here.

## Shared conventions

- **Look:** follow `STYLE.md`: charcoal `#2B3438`, paper `#FBFAF6`, Sungrown orange `#F0962E`, plain words, no jargon for buyers. Staff tools share `public/vmi/app.css`.
- **Data:** real customer, store and sales data lives only in D1 or Google, never in the repo. Tests and the preview use made-up stores and people.
- **Preview:** `node returns/dev.mjs` runs all staff tools locally at http://localhost:4174 with demo sign-in buttons and fictional data.
- **Tests:** `node --test tests/*.test.mjs` and `python3 scripts/check.py` must pass before merging.
- **Branches:** build on a branch, show Marcus, merge to `main` only after he says go. Pull `main` first, since other chats may have changed it.
- **Email:** sent through Gmail from the Sungrown account (`returns/mail-authorization.mjs`). VMI email stays off until `VMI_EMAIL_ENABLED=true`.
- **Times:** Pacific time. The VMI week starts Monday.

## Cloudflare settings (names only; values live in Cloudflare)

- **Sign-in:** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `RETURNS_STAFF`, `STAFF_DOMAIN` (optional, default sungrown.com).
- **Email:** `GOOGLE_MAIL_REFRESH_TOKEN`, `RETURNS_FROM`, `RETURNS_REPLY_TO`, `VMI_FROM`, `VMI_REPLY_TO`, `VMI_EMAIL_ENABLED`.
- **Google service account** (Drive and Sheets reading): `GOOGLE_SA_KEY`. Used by the brand asset portal and, unless `VMI_PLAN_SERVICE_ACCOUNT` is set, by the VMI plan import. Share a sheet with its email to let the site read it.
- **CRM imports:** `CRM_SOURCE_SHEET_ID` (default: the 2026 Revenue Scorecard workbook), `CRM_STORES_TAB` (default `5rd`), `CRM_ORDERS_TAB` (default `Data - 2026 Cultivera Summary`). Read with the Google service account; CSV upload works without it.
- **CRM exports:** `CRM_EXPORT_SHEET_ID` (the "CRM Exports" sheet, shared with the `GOOGLE_SA_KEY` account as Editor). Each "Open in Google Sheets" adds a tab.
- **VMI plan import:** `VMI_PLAN_SHEET_ID`, `VMI_PLAN_TAB` (default: the lead engine sheet's "VMI Plan" tab), or `VMI_PLAN_CSV_URL`.
- **VMI buyer contacts:** `VMI_CONTACTS_SHEET_ID`, `VMI_CONTACTS_TAB` (default: the Master Store & Product Data Sheet's "VMI Contact Database" tab).
- **VMI sender:** `RETURNS_MAIL_KEY` (encrypts stored mailbox permissions), `VMI_MAILBOX` (default vmi@sungrown.com). An Admin connects vmi@ under VMI → Accounts.
- **Brand assets:** `ASSETS_BUCKET`, `ASSETS_PASSWORD`, `ASSETS_ADMIN_PASSWORD`, `ASSETS_SESSION_KEY`, `ASSETS_DRIVE_FOLDER_ID`, `ASSETS_SHEET_ID`.
- **Performance:** uses `GOOGLE_SA_KEY`, which also needs BigQuery Job User and BigQuery Data Viewer. Optional: `BIGQUERY_PROJECT` (default `sungrown`), `BIGQUERY_DATASET` (default `sungrown_data`).
- **Mode:** `RETURNS_MODE=preview` turns on demo data and turns off real sign-in. Never set it in production.

## Connected systems

- **Cultivera:** no API. Specialists upload the PO PDF to each VMI order. Approved orders are put into Cultivera by hand and then marked approved there (VMI "Cultivera" tab, steps 5 and 6).
- **Sungrown Dashboard** (Order Assistant, developer Calvin): source of the recommended quantities. Its CSV upload step on VMI orders is hidden until the January integration. Plan: port it onto sungrown.com.
- **Lead engine** (Google Sheet, "VMI Plan" tab): weekly VMI assignments and lead values. Imported from the VMI Board. Being replaced by the CRM's lead engine (`/crm/#engine`), which creates deals and VMI board entries directly.
- **Headset:** inventory feed behind the Dashboard.
- **Asana CSL log:** imported into the customer service board (Admins: Import from Asana; safe to re-run). Comments and attachments stay in Asana because its export doesn't include them.
- **Pipedrive, Asana:** still in use. They are what the OS is replacing.

## Documentation plan

Each tool gets three levels of docs, all kept in the codebase next to the tool:
1. **Technical README:** setup, settings, data, rules. For developers.
2. **How to use it:** written for the person doing the job, shown in the app under **Help**, from a Markdown file. VMI's is done: `public/vmi/team/help.md`.
3. **First sign-in walkthrough:** a short guided tour that can be replayed from Help. The VMI team also gets a "You used to… now you…" guide (in its Help page).

Order: VMI, then Returns and Support, then Users.

## Changelog

- **Dec 26, 2026:** Performance at `/performance/`: weekly scorecards by region, team, marketing and leadership; quarterly goals and rocks with approval; Level 10s, one-on-ones and quarterlies; automatic numbers read from BigQuery. Tables in `migrations/0013_performance.sql`.
- **Dec 26, 2026:** CRM at `/crm/` (the Pipedrive replacement), on the shared staff sign-in: store list (Organizations) and Cultivera orders, the lead engine in code (4-week blocks, recovery, Point / Support splits, mixed-schedule groups) feeding the boards and the VMI board; five boards copied from Pipedrive with group cards; People; Activities; Analytics; cadence Dashboard; master NJ / WA / All switch; shared attribute and cadence filters; CSV and Google Sheets export (`CRM_EXPORT_SHEET_ID`); Pipedrive import for deals (open + 180 days) and activities (open + 180 days). Tables in `migrations/0012_crm.sql`.
- **Dec 26, 2026:** Returns: late items count as $0 and no longer change the process. Returns with only late items close without a payment request.
- **Dec 14, 2026:** VMI six stages (Ready to build → Order built → Order sent → Approval / edits received → Input to Cultivera → Approved on Cultivera) plus Cancelled with a reason; "Buyer page" button lets specialists enter a buyer's answer; "To key in" tab renamed Cultivera; Help tab from `help.md`.
- **Dec 14, 2026:** Customer service board at `/support/team/`: Asana-style board, one owner per ticket, support-page requests and returns become tickets automatically, Archive, Dashboard, Asana CSL import. Tables `support_tickets` and `support_events`; API `/api/support/*`.
- **Dec 14, 2026:** VMI: reads Cultivera's new PO PDF layout; Order Assistant step hidden for now; "Send it myself" (Gmail-ready email); buyer emails from the Master Sheet's VMI Contact Database tab; vmi@sungrown.com can be connected as the sender (Accounts tab, Admins).
- **Dec 10, 2026:** Brand asset portal moved to `/brandassets/`; old `/brand-assets/` links redirect.
- **Dec 10, 2026:** VMI plan import from the lead engine.
- **Dec 9, 2026:** Users page with teams and levels, Sungrown domain sign-in, `_routes.json` fix for the VMI and Users APIs.
- **Dec 9, 2026:** Support hub (`/support/`); VMI team tool and buyer page go live, with Tuesday approval target, Wednesday late notice and Thursday 2 PM last call.
- **Nov 2026:** Returns (barcode lookup, trust tier, credits, rep requests), Academy, brand asset portal.
