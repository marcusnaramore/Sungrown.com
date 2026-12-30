# QBRs (`/qbr/`)

One short quarterly business review (QBR) page per Preferred Partner. Built to be prepped in 5 minutes and run in 30.

This repository is public. Accounts, sales, notes and the quarter's focus live only in the database. Never commit a real focus file.

- **Page:** `public/qbr/` (`qbr.js`, `qbr.css`; shares `/vmi/app.css`). **Rules and sums:** `public/qbr/model.js`, used by the page and the server.
- **API:** `qbr/core.mjs` at `/api/qbr/*`. **Table:** `qbr_docs` (`migrations/0016_qbr.sql`, also created on first request). **Tests:** `tests/qbr.test.mjs`.

## The opening deck
If the quarter focus has a `story`, the rep's **Present** button opens a full-screen deck (about 10 minutes, with questions built in), then the store's numbers. Answers save to the QBR under each slide's `id` and show on the prep page. The product talk drops from 15 to 10 minutes so the meeting stays at 30. Slides, questions and rep-only notes are in the focus file, so change them by loading a new one. Notes and competitor names show only on the prep page. Pictures ride along in the focus file (`images`, name to data URI, up to 12, 500 KB each), are stored in the database and are served only to signed-in staff.

The look follows marketing's Q1 Promotional Roadmap: textured charcoal, orange dates, white capitals. A slide's `tag` is its orange date.

Slide kinds: `cover`, `text`, `gap`, `shelf` (the 8 + 4 hexagons), `pair`, `list`, `web` (wide screenshot), `roadmap` (dotted timeline, one stop per item), `duo` (two items side by side), `tease` (a picture fills the slide), `poll` (tap answers; `one` for a single choice, an item's `step` becomes a next step, a slide or item with `still` shows that picture to people who prefer less motion (an animated WebP works as a picture), `heroes` slides show up to six pictures in hexagons, with a foil edge when the item's `tag` starts with “New”, an item with `gems: true` shows two solid hexagons and a foil one in place of a picture, `pair` slides group items by `tag` into two sides, an item with `after` stays hidden until that answer is picked, `ask` adds a text box), `open` (questions with text boxes), `lineup` (named strains by line), `numbers` (this store's strain counts; an item with `when` set to `enough` or `short` shows only to stores that do or don't already order about 75% of the shelf target).

## The page
1. How we did: purchases, Full Spec carts and edibles, plus last quarter's steps.
2. Grow, Fix, Introduce, with the time split by the focus shares.
3. Next steps, five at most.
4. If there's time (folded): VMI and the five Preferred Partner standards.

**Show partner** leaves out internal notes, buyer feedback and the internal reminder. **Copy recap** makes the follow-up email text.

## Who can do what
Sales, Managers and Admins edit. VMI specialists view. The Marketing Team views too, including the deck and buyer feedback, but the server leaves out buyer names and internal notes, as in the CRM. Managers and Admins set the quarter focus. Everyone else is refused.

## Data
- **Accounts:** the CRM store list. Stores marked as parent-company members roll into their group. Preferred accounts are listed automatically; others can be added.
- **Numbers:** BigQuery `order_summary` and `order_details` (same access as Performance), refreshed when someone in Sales opens the page and the last pull is over 12 hours old. Cancelled and void orders are left out. For groups, dollars, units and orders add up; SKUs and strains are averages per store that ordered.
- **SKUs** means different SKUs *ordered* in the quarter, which is usually more than are on the shelf at once.
- **The quarter** is the one being planned. It switches to the next quarter two weeks before the current one ends.
- **Cart goal** starts at last quarter plus 15% (`GROWTH` in `model.js`), and the rep can change it.
- **Done** needs at least one next step, and keeps the numbers and focus the QBR was run with. The steps come back next quarter as "What we planned last quarter".

## The buyer's copy
`POST share` makes a view-only link (`/qbr/#view-<token>`, 60 days, one per account and quarter; `off: true` deletes it). `GET shared` and `shared-pic` need no sign-in, so they return only what the slides show: no rep notes, question slides, answers, dollars or units. Anyone with the link can open it. Save as PDF uses the browser's print, one slide per page.
