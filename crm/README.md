# Sungrown CRM (`/crm/`)

The Pipedrive replacement. It holds the store list, order history, the lead engine, deals, activities and analytics. It also puts VMI stores straight onto the VMI board (`/vmi/team/`).

- **Page:** `public/crm/` (`index.html`, `crm.js`, `crm.css`; shares `/vmi/app.css`)
- **API:** `crm/core.mjs`, served at `/api/crm/*` through `functions/api/crm/[[path]].js` (listed in `public/_routes.json`)
- **Lead engine:** `crm/engine.mjs`, which has no storage, so the tests run it directly
- **Imports:** `crm/import.mjs` reads the 5rd tab and Cultivera's Order Summary by header name
- **Tables:** `migrations/0012_crm.sql`. The app also creates them on first request.
- **Tests:** `tests/crm.test.mjs`, which uses fictional stores only

## Who can do what

| Permission | Can |
|---|---|
| Everyone signed in (`view`, `vmi`, `marketing`, …) | See deals, organizations, activities and analytics |
| `rep` (Sales Team), `manager`, `lead` | Move deals, change value, due week and owner, mark won or lost, log activities, add deals by hand |
| `manager`, `lead` | Import the store list and orders, edit lead rules on an organization, run the lead engine, change engine settings, close a block |

## Data

| Table | One row per | Notes |
|---|---|---|
| `crm_orgs` | Store or parent group, keyed by Sungrown ID | Imported from 5rd. Lead rules (rep, cadence, VMI status, VMI week, VMI specialist, VMI confidence, shared role), the store record (address, city, county, territory, route, license, UBI, tribal, month added, returns exception, class), aliases, notes and a Closed mark are edited in the app. Class comes from the monthly LCB revenue on 5rd (AAA $750K+, AA $500K+, A $250K+, BBB $175K+, BB $100K+, B under $100K); the typed Class is used only when there is no LCB figure. The 5rd Cultivera Name column becomes an alias, so orders match stores whose Cultivera name differs from Pipedrive's. Re-importing keeps notes and Closed marks. |
| `crm_orders` | Cultivera order number | Upserted on import. `org_id` is filled by matching the client name to a store name or alias. |
| `crm_deals` | Deal | `key` is the lead engine's opportunity key (`B<block>\|<Sungrown ID>\|<rep>\|<due or Recover>`), so running the engine twice never duplicates deals. Deals added by hand have no key. |
| `crm_activities` | Call, email, text, visit, meeting, sample, vendor day or task | Linked to a deal and its organization. |
| `crm_events` | Change on a deal | Stage moves, value changes, notes, activity log lines. |
| `crm_settings` | Setting | `engine` (recovery value, minimum order, VMI anchors), plus the last import and run stamps. |

Real data lives only in D1. Never commit store lists or order exports to this public repo.

## Imports

Both imports accept a CSV upload. They can also read the Google Sheet directly if the site's service account (`GOOGLE_SA_KEY` or `VMI_PLAN_SERVICE_ACCOUNT`) has Viewer access to the source workbook:

| Setting | Default |
|---|---|
| `CRM_SOURCE_SHEET_ID` | the 2026 Revenue Scorecard workbook (`1Mrvjx…`) |
| `CRM_STORES_TAB` | `5rd` |
| `CRM_ORDERS_TAB` | `Data - 2026 Cultivera Summary` |

**Store list columns** (row 1 headers): `Sungrown ID`, `Name` and `Rep Name` are required. These are also read when present: `State`, `Pipedrive ID`, `Segment`, `Growth Account`, `Group / Parent Company`, `Buyer Type`, `Shared Role`, `Address`, `City`, `Territory`, `Route`, `License`, `Store Phone #`, `Contact`, `Contact Email`, `Multiple Store Buyer`, `Multiple Store Email`, `Desired Cadence (Weeks)`, `VMI Status`, `VMI Week`, `VMI Specialist`, plus `Store Name`, `Alternative Name`, `Name on Headset Bridge` and `Retail Partner` as aliases.

- A row whose `State` contains "Group", or whose ID starts with `PC`, is a parent group.
- A store whose `Buyer Type` mentions "Parent" rolls into its `Group / Parent Company`.

**Order columns:** `Order #`, `Client` and `Submitted Date` (or `Order Date`) are required. Revenue is `Grand Total`, falling back to `Order Total`.

## Lead rules

These match the Google Sheet lead engine (Maintainer Guide, Nov 30, 2026). The one difference is that the CRM reads current data, where the sheet read whatever its imports held when it ran.

- **Blocks** are four Monday-due weeks starting from the Monday you choose. Titles use the ISO week number (`W50`); the year end runs W51, W52, W53, W1.
- **Orders that count:** deduplicated by order number, with cancelled or void orders and zero totals dropped. Only orders within 365 days of the as-of date are used.
- **Status** is set by days since the buyer's last order:

  | Days since last order | Status | Leads |
  |---|---|---|
  | 0–30 | Active | Scheduled |
  | 31–90 | Slipping | One recovery lead in week 1 at the recovery value ($1,500) |
  | Over 90 | Lapsed | None |
  | No orders | New | None |

- **Scheduling:**
  - Non-VMI and paused VMI stores are due the Monday of their last-order week plus the cadence, no earlier than week 1, then every cadence weeks.
  - VMI stores (status `yes` or `auto`) follow fixed calendars: Weekly, Blue (odd ISO weeks, anchor Jan 12, 2026), Orange (even, anchor Jan 5, 2026), a week of the block (`1`–`4`), a start date in VMI Week, or an anchor set in engine settings.
  - Blue and Orange need a 2-week cadence.
  - Anything else goes to "Stores to review".
- **Value:**
  - A store's value is the average of its positive order weeks.
  - A group's value is the sum of its stores' values.
  - Either is rounded up to the next $100.
  - Recovery leads use the recovery value.
- **Groups:**
  - Member stores roll into their parent. The parent's rules win, and a blank parent rule inherits only when all members agree.
  - A group spread across several reps becomes one lead per rep, valued at that rep's stores.
  - The lead is tagged `[Support]` if any of that rep's stores say Support in Shared Role, and `[Point]` otherwise.
- **Titles:** `W50 | Recover | VMI | Growth | Store [Point]`. The labels VMI and Growth are also stored on the deal.
- **VMI board:** when deals are created, every VMI store in a VMI lead gets a VMI board entry for its due Monday, with the specialist from VMI Specialist.
  - Stores already on the board that week are skipped, as are stores paused on the VMI board.
  - The entry carries the store's value and the deal key, so lead, proposal and approval can be compared.

**Checked against the sheet:** with the Dec 5 order history and today's store list, 300 of the sheet's 323 W50–W53 Washington leads came out with identical titles. The rest differ because of orders and 5rd edits made after the sheet ran. Of scheduled leads with the same title, 219 of 251 have identical values. Most others are within $100. Split-group Support values differ where reps were reassigned on Dec 7.

## Deal board

Stages: 0 Lead Pool → 1 Working This Week → 2 Followed Up Wednesday → 3 Did Not Convert → 4 Approved This Week → 5 Approved – Prior Weeks → 6 Likely Lost. Each keeps its Pipedrive stage id (in `STAGES`) for the mirror.

Deals stay open all block. **Close a block** (Lead engine page) marks deals won or lost:

- Approved and Prior-week deals are marked won.
- Every other open deal is marked lost, with the reason "No order this block" (or "Likely lost").

## Not built yet

- Copying deals, activities and stage moves to Pipedrive while both systems run (needs a `PIPEDRIVE_API_TOKEN` secret)
- People (buyer contacts) as their own records, imported from the Pipedrive People export
- The weekly leads-vs-orders review (Week 50 miss review, automated)
- New Jersey orders (Apex/Thrills export)
- Help page and first sign-in walkthrough

## People

- **People** are buyers and contacts, each linked to one store or group (organization). Import the Master Contacts sheet or a Pipedrive People export as a CSV on the People page (managers and leadership). People are matched by Contact ID, Pipedrive person ID or email, so importing again updates them instead of adding copies. Rows marked archived or merge are skipped. Lead buyer, notes and archived set in the app are kept on re-import.
- People show on their organization and on each deal for that store (or its group). Activities logged on a deal can name the person they were with.

## Groups whose stores keep different schedules

When a group's parent row leaves cadence, VMI status or VMI week blank and its stores disagree (Commencement Bay: Black Norpoint and Yellow Fife weekly, Green 72nd and Red Tacoma on Blue weeks), each store keeps its own schedule. The group still gets one lead per Monday, covering only the stores due that week. VMI week "Both" means every week.

## Boards

Five boards, copied stage for stage from Pipedrive (stage ids kept for the mirror):

| Board | Stages | How deals get there |
|---|---|---|
| WA - Monthly Orders | 0: Monthly Lead Pool → 1: Working This Week → 2: Followed Up Wednesday → 3: Did not Convert This Week → 4: Approved - This Week → 5: Approved - Prior Weeks → 6: Likely Lost | Lead engine (WA stores), 4-week blocks |
| NJ - Monthly Orders | 0: Monthly Lead Pool → 1: Working This Week → 2: Followed Up → 3: Past Due - Still Working → 4: Approved → 5: Orders from Prior Weeks | Lead engine (NJ stores), 4-week blocks |
| WA - New Business | Lead In → Intro Phone Call Made → Reached Buyer → Trade Samples Received → Proposal Made → Next to Convert (Warm) → Order Made → Archive → Stale Leads | Added by hand: new product lines for existing stores, or new stores |
| NJ - New Business | Lead In → Non GP Partner → Intro Phone Call Made → Reached Buyer → Metrc / Parking Lot Samples Received → Proposal Made → Next to Convert (Warm) → Order Made → Archive | Added by hand |
| New Market Opportunities | Opportunity Identified → Contact Made → Intermediary Contact Meeting → Exploratory Meeting → Onsite Visit → Deal Structuring → Agreement → Stale / Dead End | Added by hand; the company doesn't need to be on the store list |

- Approved / Order Made / Agreement count as won; Likely Lost and the stale stages count as lost. Working This Week and Approved - This Week flag a deal as stale after 7 days, as in Pipedrive.
- A deal can move to another board (it starts at that board's first stage). Moving into a won stage stamps Pipedrive's "Date Approved". "Finalized Date & Amount", Pipedrive's deal labels and lost reasons are kept as they are there.

## Group cards

On every board, a group's deals in the same stage (several Floyd's stores, owned by different reps) stack into one card: the group total, a line per rep, and a row per store deal. When you own any of them, yours show in full color with an orange edge and the rest are dimmed. "My deals" still shows the rest of any group you work, dimmed, and they don't count in your totals. Click the group name for the whole company on that board: totals by rep and every deal by stage. "Groups: Store by store" turns stacking off.

## Pipedrive import (deals and activities)

On Organizations → Import (managers and leadership). Import organizations and people first so deals and activities link up.

- **Window:** open deals plus deals closed or updated in the last 180 days; open activities plus activities due or done in the last 180 days. Older history is for the BigQuery vault (`pipedrive_archive`, not built yet), not the app.
- **Sources:** a Pipedrive CSV export (Deals or Activities, with the ID columns) or, once `PIPEDRIVE_API_TOKEN` is set (`PIPEDRIVE_DOMAIN`, default `sungrown`), straight from the Pipedrive API.
- **No doubles:** imported deals get the key `pd:<deal id>` and activities the id `pd-<activity id>`. Running it again updates them. Until the cutover, Pipedrive wins: stage, status, value and owner are overwritten from Pipedrive.
- **Lead-engine deals:** a monthly-board deal from Pipedrive for the same store and due week as a lead-engine deal takes over that deal (it gets the Pipedrive id) instead of adding a second one. The due week comes from the "W51 | …" title, else the expected close or created date.
- **Boards and stages** are matched by Pipedrive stage id (API) or board + stage name (CSV). Unknown stages are skipped and listed. **Owners** are matched to staff accounts by name; unmatched owners are kept by name and listed in the preview.
- **Activity types** are Pipedrive's (Call, Meeting, Demo Meeting, Store Visit, Samples, Buyer Experience, Email, Text, Shelf Snapshot, Vendor Day) plus Task, with Pipedrive's outcomes.
- Pipedrive leads aren't imported: the lead engine creates monthly leads straight onto the boards.

## Market switch and dashboard

- **Market switch** (NJ / WA / All, top right) filters every page: the boards offered on Deals and Analytics, Organizations, People, the Dashboard and the Lead engine (a WA run only builds WA leads).
- **Dashboard** (cadence): accounts, Current 30 (ordered in the last 30 days), Current 90, orders and dollars per month per account (last 90 days, accounts that ordered), revenue against the prior 90 days. "As of" is the latest order imported. Broken out by Growth, Preferred partners, Regular partners and Prospects, plus the last 6 months and a store list.
- **Filters**: attributes (Growth, VMI, Preferred Partner, Prospect) and cadence (Declining or Increasing over the last 90 days by 15%+, Recover = last order 31-90 days ago, Resuscitate = nothing in 90+ days). Boxes in one row widen the list; the two rows narrow each other.
- **Deal card**: the stage is a progress bar; click a segment to move the deal there.

## Lists, filters and export

- Organizations and People show the full list. The filter panel (attributes, cadence, rep, territory, search) is shared with the Dashboard, so a view set up on one page carries to the others; People filter by their store's attributes.
- **Export CSV** downloads exactly the filtered rows. **Open in Google Sheets** appears once `CRM_EXPORT_SHEET_ID` is set: each export becomes a new tab in that sheet. The sheet is "CRM Exports" in Marcus's Sungrown folder, shared with the site's service account (`GOOGLE_SA_KEY`, brand-portal-sync@…) as Editor; the account can't create files in someone's Drive. The Google Sheets API must be on in that account's Google Cloud project.
- The Dashboard keeps the summary and the 10 biggest declines, with a link to the full filtered list on Organizations.

## Sortable lists
Every list table keeps its header row in view while the list scrolls (the list box is capped at 72% of the screen) and
sorts when a header is clicked; click again to flip. On phones, where table headers are hidden, a **Sort by** bar does
the same. A sort survives filtering and redraws until the page is left.

## Store page
`#store/<Sungrown ID>` (Organizations rows open it; the store drawer links to it). It shows calls, store visits,
meetings and samples done in the last 30 and 90 days, and **5 key learnings** from the last 30 days of activity notes:
the most common note topics (stock, sell-through, feedback, pricing, budget, competition, reach, samples, education,
displays, product issues, follow-ups), each with its count and the most recent matching line. Topics are keyword
matches (`crm/insights.mjs`), not AI.

## Activity Planner
`#planner`. For a rep and a week: the week's targets (60 calls, 17 store visits in a Field Week or 5 in a Follow-Up &
Prep week, 5 meetings, 5 samples) with progress from done activities, and suggested stores for each:
- **Meetings:** the biggest declines (to assess), then the strongest growers (to expand).
- **Store visits:** the best of declines, recovers, growers and high-class win-backs; in a Field Week clustered on the
  2-3 routes with the most value.
- **Calls:** every recover (no order in 31-90 days), then win-backs (90+ days), declines, growers, stores due on their
  cadence, then steady stores nobody has contacted in 3 weeks.
Each suggestion says why, and **Add** puts a planned activity on the rep's list. Each rep picks their week type at the
top (stored per rep and week; Admins can set anyone's). Ranking weighs class, partner tier, VMI and 90-day revenue.

## Rep insights
At the top of Activities, for the chosen rep and this week: counts against target, the week's big note topics,
**Wins** (orders from their stores, deals approved, positive feedback, targets hit), **Follow up** (overdue activities,
promised follow-ups in notes, sample drops with no follow-up in 5 days), **Problems to fix** (stock, product, price,
budget and competition notes, the biggest declines, recovers not contacted in 2 weeks) and up to four **coaching**
tips. Tips compare the rep's last 4 weeks with the team median: phone reach (Connected outcomes and note wording),
calls and visits that led to an order within 2 weeks, topics per visit note, notes coverage. "Everyone" shows one row
per rep. Rule-based; an AI version can come later.

## Pilot fixes (panel review, Dec 27 2026)
- **App edits win over imports.** Once a store, contact, deal or activity is edited here it carries `appEdited`. Store,
  people and Pipedrive imports then only fill fields that are blank here, and list every field where the file differs
  (shown before you import, and saved with the import). Stores and contacts keep an **Edit history** (`crm_history`):
  every change made here or by an import, with who and when. **Import switches** (Organizations → Import) turn the
  store, people and Pipedrive imports off at cutover.
- **Orders from BigQuery.** WA orders sync from `sungrown_data.order_summary` once a day, the first time someone opens the
  CRM (or *Sync orders now*). Each sync replaces the last 120 days (`CRM_ORDERS_WINDOW_DAYS`): changed orders update,
  orders gone from Cultivera are removed, older orders and NJ orders are left alone. Cancelled and void orders are never
  stored and every order read skips them. NJ orders are still uploaded. Same source as Performance, so revenue matches.
  The site's service account (`GOOGLE_SA_KEY`) needs **BigQuery Job User** on project `sungrown` and **BigQuery Data
  Viewer** on dataset `sungrown_data`.
- **Phones.** A deal opens with Call, Visit and Sample buttons; contacts are tap to call, text or email; the deal's fields
  sit under *Deal details* and the board filters under one *Filters* button (both open on a wide screen).
- **Contacts and exports.** Buyer emails and phones are sent only to Sales, Managers, Admins and VMI specialists; everyone
  else gets names and roles. CSV and Google Sheets exports are for Sales, Managers and Admins, go through the server and
  are logged (`crm_exports`, Organizations → Import → Export log).
- **Help** tab, a **Tools** menu linking the other staff tools, and `/crm/*` page protections in `public/_headers`.

### Retest fixes (R1 to R5, Dec 27)
- **R1:** the first store, people or Pipedrive import after this update can't tell older app edits from file values, so it
  overwrites nothing in an existing record: every difference, blanks included, is listed with a tick box ("Use file", or
  all). Unticked values are kept and that record is protected from then on. For deals, only deals with a person-made
  change in their history are held back; on that first Pipedrive import, activities already here are left as they are.
  `import-reviewed` (crm_settings) records each kind's first reviewed import.
- **R2:** contact history is only for `CONTACT_ROLES`; others see store history with email and phone values blanked, and
  `me` never carries import conflict lists.
- **R3:** an orders sync that would remove more than 5% of the window's orders (at least 10) stops and changes nothing;
  Managers and Admins can choose *Sync anyway*. A stopped or failed sync doesn't count as the day's sync.
- **R4:** the automatic sync waits until 7:15 AM Pacific. A *Sync now* before then works but doesn't count as the day's.
- **R5:** `appEdited.fields` records which fields a person changed; a field they cleared or unticked is never refilled
  by an import, only listed.
- **Notes (Marcus, Dec 27):** activity notes, deal comments, store and contact notes, and the quotes in key learnings and
  rep insights go only to `CONTACT_ROLES`, because reps type phone numbers and emails into them. Others still see the
  activities, topics and counts.
- **Phone menu:** under 820px wide the CRM menu is one line that scrolls sideways, with the NJ / WA / All switch first.

## Dec 28
- **Data tab** (`#data`, Managers and Admins): a status table for every source (WA orders from BigQuery, order uploads,
  store list, people, Pipedrive deals and activities, Pipedrive live), the import switches, every upload and sync button,
  and the export log. Organizations and People no longer hold imports.
- **Pipedrive live updates:** `POST /api/crm/pipedrive/webhook` (HTTP Basic, `PIPEDRIVE_WEBHOOK_USER` /
  `PIPEDRIVE_WEBHOOK_PASSWORD`). Pipedrive's activity webhook (v1 or v2) adds, changes or deletes that one activity with
  the import's rules: activities edited here are never overwritten or deleted, done ones older than 180 days are skipped,
  nothing happens while Pipedrive imports are off. Owner names come from the webhook, or from Pipedrive's users list when
  `PIPEDRIVE_API_TOKEN` is set (cached a day). Status in `pipedrive-live`.
- **Planner books:** a rep's book is the stores whose Rep Name matches them by full name, a first name only they have, or
  their email's first part (`ownerMatcher`); insights use the same. `?book=<Rep Name>` plans any store-list rep; the page
  lists those under "Reps in the store list" and explains an empty book.
- **Sorting:** every sortable header shows a faint ↕; People starts A to Z by name.
- **Dashboard:** Biggest growers (dollar gain, new stores included) above Biggest declines.
