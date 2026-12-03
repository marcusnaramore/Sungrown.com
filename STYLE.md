# Sungrown.com visual style

The working style guide for new pages on sungrown.com. It is drawn from the
Preferred Partner page (`/partners/`, Dec 2026), the first page built on this
system. Use it for every new page, and update it when a decision changes.

The older pages (`/`, `/about`, `/resources`, `/moodlist`) still carry the
Squarespace look (Oswald + Poppins, teal and green). See **Open decisions**.

---

## Principles

1. **Every style has one job.** If a color, card or line appears, it means
   something. Don't add a new treatment without giving it a rule here.
2. **Repeat structure, not decoration.** Sections that belong together use the
   same layout. Repetition is what makes a page read as a system.
3. **Space separates, not boxes.** Prefer whitespace and a hairline over
   cards, fills and borders.
4. **Say less, bigger.** One idea per section, stated in a headline a buyer can
   repeat.

---

## Color

| Token | Hex | Job |
| --- | --- | --- |
| Charcoal | `#2B3438` | Bookends only: header, opening section, the closing form. Never a content card. |
| Charcoal 2 | `#364247` | Raised tiles *inside* charcoal areas only. |
| Sungrown orange | `#F0962E` | Primary buttons, and accent type on charcoal. |
| Deep orange | `#C96A12` | The big section verbs and numerals on light backgrounds (passes large-text contrast). |
| Rust | `#9A5410` | Orange used as small text on light backgrounds. |
| Paper | `#FBFAF6` | Page background. |
| Highlight | `#F3F1EA` | The recommended column of a comparison table. Nothing else. |
| Band | `#F1EFE7` | Full-width background for a section that steps outside a sequence (the first-90-days timeline). One per page. |
| Ink | `#17201B` | Headlines and item titles. |
| Body gray | `#4A554E` | Paragraphs. |
| Meta gray | `#5B665F` | Labels, captions, fine print. |
| Hairline | `#DDE1E2` | The only divider color. |
| On-dark text | `#FBFAF6` / `#D6DCDE` | Headlines / body on charcoal. |

Orange is never decoration: no orange lines, borders or backgrounds.

## Type

- **Headings:** Space Grotesk 700, tight tracking (-0.01 to -0.035em).
- **Body and UI:** Inter 400/500/600.
- **Wordmark:** the logo image (`/assets/8ff0d31e76409886.png`, white, for dark
  backgrounds). Never typeset "SUNGROWN".

| Level | Size | Use |
| --- | --- | --- |
| Display | 60–64px | One per page, in the opening section. |
| Section verb | 64–120px (`clamp`) | The numbered words in a sequence: ¹Plan. ²Promote. ³Stock. |
| H2 | 40px | Page sections: "Two ways to partner with us", "Your first 90 days". |
| H3 | 32px | Module headlines under a verb. |
| Lede | 17–19px, line-height 1.55–1.6 | The paragraph under a heading. |
| Item title | 17px / 600 | Titles in item lists. |
| Body | 15px, line-height 1.55 | Item descriptions. |
| Label | 13px / 600, Meta gray | Small labels above an item ("Week 1", "Monday"). Sentence case, no letter-spacing. |
| Fine print | 12–13px, Meta gray | Data sources, targets, legal. |

No uppercase letter-spaced "eyebrow" labels except the single one in the
opening section.

## Layout

- Content width **1200px**, 24px side padding.
- **Page sections** start 120–160px apart.
- **Modules** (the parts of a sequence) share one two-column layout:
  - **Left** (`flex: 1 1 360px`): numeral + verb, H3, lede, one outlined button.
  - **Right** (`flex: 1.4 1 460px`): an item grid, 2 columns, 32px row gap.
  - Modules are separated by a full-width hairline and 120px of space.
- Everything wraps to one column on phones; no fixed heights on text.

## Components

**Item** — the default way to show a benefit, step, stat or rule.
A 1px hairline on top, 16px space, bold title, short description. No fill, no
border, no radius. Optional Label above the title.

**Stat** — an Item whose title is a 48px Space Grotesk number, with the
caption as its description. Always cite the source in fine print.

**Buttons**
- *Primary* — orange fill, ink text, 8px radius. Only for the page's main
  action (book a consultation): in the header, the opening section and the form.
- *Secondary* — 1.5px charcoal outline, charcoal text; fills charcoal on hover.
  Used inside modules, directly under the paragraph.
- *On dark* — 1px `#6E7C82` outline, paper text.

**Icon item** — an Item with a 22px stroke icon (1.7px, charcoal) in a 44px
rounded Band-colored tile, in place of the hairline. Use for lists of
concepts (what something is, settings, controls). Not for steps, stats or
FAQs. One icon style per page; no emoji.

**Comparison table** — for options side by side (Partner vs Preferred
Partner). Placed near the end of a page, after the story, not at the top. Rows
are hairline-separated; checkmarks and dashes, each with screen-reader text; the
recommended column gets the Highlight tint. No cards.

**Timeline** — for steps over time (first 90 days). A 2px charcoal line on top
of each step with a 14px charcoal dot at its start, then Label, 18px title,
description. Sits on a Band. Stacks vertically on phones.

**FAQ** — question in 17px/600, answer in body gray, hairlines between.

**Form** — sits in the charcoal closing block. Paper inputs, 8px radius,
labels above fields.

## Voice

- Talk to the buyer ("your shelf", "your store"), short sentences.
- Lead with the benefit, then the mechanism.
- Use Sungrown's own terms: **QBR** (spell out "quarterly business review (QBR)"
  on first use), **parameters** (lowercase on the site; capitalized looks like a typo to buyers), **VMI**, **Preferred Partner**.
- Don't advertise discounts or margin planning.
- Numbers on the page must come from real data with a stated source and date.
- Spell the company **Sungrown** (lowercase g).

## Compliance

Every page carries the **LCB Disclaimer** warning in the footer, matching the
homepage text.

## Open decisions

- **Two type systems.** Legacy pages use Oswald + Poppins; new pages use Space
  Grotesk + Inter. Pick one site-wide.
- **Two palettes.** Legacy pages use teal `#80B0A7` and greens (`#27594F`,
  `#143D35`); the new system uses charcoal and the orange from the logo and
  the marketing one-pager. Pick one, or define how they coexist.
- **Header.** The partners page has its own header; legacy pages use the
  Squarespace header. Unify once the type and color decisions are made.
