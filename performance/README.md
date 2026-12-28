# Performance

Scorecards, quarterly goals and rocks, Level 10s, one-on-ones and quarterlies, at `/performance/`. Replaces the team scorecard sheet, the individual and marketing scorecards, the Asana meeting agendas and the quarterly docs.

This repository is public. Real names, goals and numbers live only in the database. They arrive through a private **setup file** that an Admin loads once.

## Setup

1. Deploy. The tables create themselves (also in `migrations/0013_performance.sql`).
2. An Admin opens `/performance/` and loads the setup file. Loading it again later never overwrites typed numbers or agendas.
3. **Settings > People:** match each person to their sign-in email, and set leadership access. *Level 10 access* opens the leadership scorecard, Level 10 and quarterly without cash, labor and profit; *Leadership* shows those too. Nobody but Admins has either until then.
4. **Automatic numbers:** in Google Cloud, give the site's service account (`GOOGLE_SA_KEY`) *BigQuery Job User* on the project and *BigQuery Data Viewer* on the dataset. Share the vendor day log sheet with it as Viewer. Until then the page shows the numbers from the setup file and says how old they are.

## How numbers work

- **Weeks** run Monday to Sunday with ISO numbers. A week that crosses quarters is stored as two parts, each known by its first date (`public/performance/weeks.js`). Each quarter counts only its own days.
- **Pace** = (so far / goal) / (days counted / days in the quarter), through the last finished Sunday that the data covers. 100% or more is on track, 90 to 99% is close (amber), lower is off track, judged on the percentage shown (`standing` in `weeks.js`).
- **Measures** are automatic (`a`), typed (`t`) or one row divided by another (`r`). `last` means use the latest week instead of adding them up.
- **Automatic numbers** (`auto.mjs`): three read-only queries, grouped by store, matched to the CRM store list (or the 5rd tab until that is loaded). Refreshed when someone opens the page and the last refresh is over 6 hours old. If a refresh fails, or finished weeks come back over 20% lower, the last good numbers stay and Settings says why.

## Who sees and changes what

Enforced in `core.mjs` (`readable` and `check`), not by the page.

| | View | Type numbers | Goals and rocks | Measures, regions |
|---|---|---|---|---|
| Anyone signed in | team, marketing and region scorecards | no | no | no |
| Person covering a region | same, plus Level 10 and their one-on-ones | their region | submit theirs | no |
| Marketing Team | same | marketing scorecards | submit theirs | no |
| Manager on Sales or Marketing | same | everything but leadership | approve | yes |
| Level 10 access (set by an Admin) | plus leadership scorecard, Level 10 and quarterly, without rows marked `sec` | leadership rows they can see | submit theirs | no |
| Leadership (set by an Admin) | plus the `sec` rows: cash, labor, profit | leadership | approve | leadership |
| Admin | all but other people's one-on-ones | everything | approve | yes, plus people and setup |

- Ids starting `LD.` or `X.` are leadership-only. Keep that prefix on any new leadership measure or rock.
- A measure marked `sec` hides its whole category from Level 10 access, including rows added to it later, rows calculated from it and rocks linked to it.
- One-on-ones: the two people, plus `owner` in the setup file.
- Closing a quarter locks its numbers, goals and rocks.

## Data

`perf_state` holds one row per typed value, so two people can edit at once; a save based on an old version is refused. `perf_history` keeps every change with who and when. `perf_docs` holds the setup and each quarter's automatic numbers. While a meeting is open the page asks for changed rows every 20 seconds, which reads only those rows.

`npm run dev` has sample data: sign in as Admin and choose **Use sample data**.
