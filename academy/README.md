# Account Representative Academy (`/academy/`)

A signed-in portal for Sungrown account reps: lessons, auto-graded quizzes,
exercise submissions, manager review, and readiness calls for each standard.

## What lives where

| Piece | Location |
| --- | --- |
| Portal page, styles, app | `public/academy/` (no lesson content) |
| API | `academy/core.mjs`, routed by `functions/api/academy/[[path]].js` |
| Tables | `academy_content`, `academy_progress` in the `RETURNS_DB` D1 database (`migrations/0007_academy.sql`; also created on first request) |
| Lessons, quizzes, answer keys, facts to verify | **Not in this repository.** Leadership uploads a content file (`academy-content.json`) on the portal's **Content** page. It is stored in D1 and only served to signed-in staff. Quiz answers never leave the server until a quiz is graded. |

This repository is public. Never commit the content file, lesson text, quiz
answers, or discount and margin material.

## Sign-in and roles

The Academy uses the same staff sign-in as the returns workspace (Google, the
`sg_staff` cookie on `sungrown.com`). One sign-in covers both. Sign-in from the
Academy returns to `/academy/`.

Access comes from the private `RETURNS_STAFF` secret. Add each person as
`"email": {"name": "…", "role": "…"}` or `"roles": [ … ]`:

| Role | Academy access |
| --- | --- |
| `rep` | Learner: lessons, quizzes, submissions. Listed on the Team page. |
| `manager` | Team page, reviews (Pass / Try Again), readiness calls, open items. No returns approvals. |
| `lead` | Everything a manager can do, plus content upload. |
| `owner`, `finance` | Can read lessons and take quizzes. |

Staff sessions last 8 hours by default. Set `STAFF_SESSION_HOURS` (1–720) to
keep people signed in longer; this applies to the returns workspace too.

## Preview

Preview deployments use public, fictional demo roles. Content upload is refused
there, so real lessons are never stored in the preview database. Review the
Academy on www.sungrown.com after deployment. Locally, `node returns/dev.mjs`
serves it at http://localhost:4174/academy/ and allows uploads.
