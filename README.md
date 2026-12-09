# Bengu

Bengu helps any group share costs over weeks, months or years: a parent's medical care, elder care, education, a household, a trip, a wedding, a club, a building project, a fundraiser, a funeral or a pet. Everything is free; AI bill reading is an optional paid add-on per circle (Bengu Plus).

- **Every bill in one place.** Add a bill with a photo or PDF of the receipt. The amount is split automatically.
- **Shares each person chooses.** Use any percentages, equal or not. A single bill can be split differently when needed.
- **Two ways to share costs.** Split each actual bill, or set a fixed amount per period (for example ₹60,000 a month for a nurse).
- **Billing periods.** Weekly, fortnightly, monthly or quarterly, each with a due day. There's a statement for any date range, exportable as PDF or CSV.
- **Reminders on WhatsApp and email.** These go out automatically each period in the member's own language. The organiser can also send them on demand, or nudge one person on WhatsApp in a single tap.
- **Pay any free or low-cost way.** UPI, Wise, Remitly, Zelle, PayPal, Revolut, Venmo, Cash App, SEPA, Indian or international bank transfer, M-Pesa, Pix or cash. Money goes straight to the person or hospital you choose. Bengu only shows the payment details and opens the payer's app.
- **Trust built in.** Payments can need the organiser's confirmation. Someone who pays a bill from their own pocket is credited automatically. There's a full activity log, a reminder log and reimbursements.
- **Family members without the app** can still be added and reminded. They can claim their place later.
- **Insights.** 12-month spend vs paid-in chart, category split (all time / 90 days), who has paid what against their agreed share, top sellers, largest bills, record health, CSV export.
- **Circle agreement.** The organiser publishes a short agreement built from the circle's own settings (shares, period, due day) plus their rules (large-cost limit, late reminder, notice to leave, a mediator, extra terms). Members sign by typing their name; each signature stores the time and a SHA-256 fingerprint of the exact text. Versions, PDF export. It is an electronic record of consent, not legal advice.
- **Twelve circle types** with their own categories: medical, elder care, education, household, trip, event, project, club/community, fundraiser, funeral/memorial, pets, other.
- **Seven languages:** English, हिन्दी, বাংলা, नेपाली, Español, Français, Português.
- **One codebase for iPhone, Android and the web** (Expo SDK 58 / React Native 0.88). The backend is Supabase.

## Folder layout

```
app.json, package.json, eas.json   app config (name, icons, bundle id com.macronations.saath)
src/app/                           screens (Expo Router — every file is a screen)
src/lib/                           data, money formatting, payments, translations (strings.*.ts)
src/components/                    shared UI
assets/                            icon, splash, favicon
supabase/migrations/               database (already applied to the live project)
supabase/functions/                edge functions (already deployed)
.github/workflows/                 cloud builds for the phone apps + web deploy
SETUP-GUIDE.md                     what's live, and the steps to the App Store / Play Store
```

## Backend (live)

The backend lives in the Supabase project **strategyarena** (`qgelvmefyexyzpwqupev`), because the free plan's two-project limit was reached. It's fully separated from the course data:

- Every table and function starts with `saath_`, row-level security is on everywhere, and signed-out and anonymous users get nothing.
- Receipts are stored in a private bucket, `saath-receipts`.
- There are four edge functions: `saath-signup`, `saath-reset`, `saath-remind` and `saath-account`.
- A daily job, `saath-daily-reminders`, runs at 13:23 UTC (6:53 pm in India, 8:23 am in New York).

To move Bengu to its own project later, run the five migration files in order on the new project, deploy the four functions, and change `extra.supabaseUrl` and `extra.supabaseKey` in `app.json`.

## How Bengu uses AI and what it costs

Bengu calls Anthropic's Claude in two places: **reading a bill** (scan, to pre-fill the form) and **Bill Check** (looking for signs a bill is wrong). Every call is logged with its cost in `saath_ai_usage`; view `saath_ai_v_daily` shows spend per day, function and model.

**Reading a bill.** Claude Haiku (cheap) reads every file first. Claude Sonnet takes a second look at the amounts only when it isn't safe to trust Haiku alone: Haiku isn't confident, the bill is handwritten or in an Indian script, the numbers don't add up, or nothing was found. In tests Haiku and Sonnet agreed on handwritten amounts except one photo where both were unsure, so handwritten and Indian-script bills always get the Sonnet check (settings `haiku_handwritten`, `haiku_indic`). If both are unsure, the app shows the amount as low confidence for the family to check. It never guesses.

**Bill Check.** It runs cheapest first:
1. Rules in code, which are free: arithmetic, above-MRP prices, expired stock, the GSTIN checksum, duplicates, dates and the patient name.
2. The read from the scan is reused, so the file isn't read twice. A full Sonnet forensic read happens only when someone taps "Check again" on a bill of ₹10,000 or more (`escalate_amount`), a poor copy, or a bill that doesn't add up.
3. Prices are first compared with what other Bengu users paid locally, which is free. A web search runs only for the top 3 items of ₹500 or more, at most 2 searches, and only when local data is thin. Results are cached for 30 days and shared across circles. Web search never runs on the automatic check after adding a bill. When `SAATH_BILL_CHECK_PAID=true`, it runs only on the paid plan.

**Cost per bill** (one phone photo, read and automatically checked; measured November 2026):

| Bill | Before | Now |
|---|---|---|
| Printed, clear | ~$0.04 | ~$0.0013 |
| Handwritten, photo resized by the app (1600 px) | ~$0.04 | ~$0.011–0.015 |
| Handwritten, full-size photo (older app) | ~$0.04 | ~$0.016 |
| "Check again" on a handwritten bill of ₹10,000+ | ~$0.02 | +~$0.013–0.022 |

**Limits** (table `saath_ai_config`; change a value with `update saath_ai_config set value='10' where key='daily_cap_usd';`):
- $2 per circle per month (`saath_circles.ai_monthly_cap_usd`). When it runs out, the app says so, bills can still be added by hand, and the free rules still run.
- $5 per day across the whole app (`daily_cap_usd`).
- 30 scans per person per day, 40 checks per circle per day, and 20 AI calls per person per hour.
- Files over 15 MB or PDFs over 40 pages are refused with a clear message.
- An alert row goes into `saath_ai_alerts` (emailed through Resend if `RESEND_API_KEY` is set) the first time a day's spend passes $1 (`alert_daily_usd`), or when a cap is hit.

**Secrets / settings the functions read** (Supabase → Edge Functions → Secrets): `ANTHROPIC_API_KEY` (required); optional `SAATH_FAST_MODEL` (default `claude-haiku-5-5`), `SAATH_STRONG_MODEL` (default `claude-sonnet-5-5`), `SAATH_PRICE_MODEL` (default Haiku), `SAATH_BILL_CHECK_PAID` (`true` = web price check only on the paid plan), `RESEND_API_KEY` and `SAATH_EMAIL_FROM` (alert emails). The older `SAATH_SCAN_MODEL` / `SAATH_CHECK_MODEL` are no longer used.

**Quality test.** `eval/compare.py` compares Haiku against Sonnet on a test set and fails if handwritten or Indian-language amounts differ. Run it again whenever models or prompts change.

## Bengu Plus (AI as a paid add-on)

- **Free forever:** circles, members, bills, splits, receipts, reminders, payments, statements, basic Bill Check rules, Insights and agreements.
- **Bengu Plus (per circle, not per person):** AI bill reading, multi-page PDF splitting, deep Bill Check (line items, tampering, price checks).
- **Prices** are regional (table `saath_pricing`, editable in the admin console). Examples: US $3.99/mo · $29.99/yr · $8.99 for a 90-day pass; UK £3.49; EU €3.99; India ₹149/mo · ₹999/yr · ₹349 pass; everywhere else $2.49. Each tier also sets the Plus circle's monthly AI allowance (A $4, B $3, C $1.50, D $1).
- **Who gets AI** (`saath_circle_ai_status`): admin switch Off → off; admin switch Always on → on; Plus active → on; charging off (`ai_paid_enabled = false`, the default) → on for everyone; otherwise the free trial (`free_ai_trial_scans`, default 10 reads per circle), then manual entry.
- **Payments are not connected yet.** "Request Plus" in a circle sends a request to the admin console (Plans tab). Collect payment yourself, then press Grant. When a payment provider is added, it only needs to call the same grant function.
- Before switching charging on: give your own circles Plus, or set their AI to "Always on" (Circles tab).

## Revenue features (migration 018)

- **Referral partners** (`saath_partners`, admin console → Links). Money-transfer services show on the Pay screen for people paying from another country; labs and pharmacies show in Care. The app gets the link from `saath_partner_open`, which counts the tap (circle and country only, no person) in `saath_partner_clicks`. Replace each URL with your referral/affiliate link after joining the partner's programme. Every partner button carries a "Bengu may earn a referral fee" line.
- **Care** (`circle/[id]/care`): medicines with times and refill dates, a dose tick list for today, doctor visits, tests, hospital stays and caregiver attendance (`saath_care_meds`, `saath_care_doses`, `saath_care_events`). Shown on medical, elder-care and pet circles.
- **Year report** (`circle/[id]/report`): calendar or April–March year, spending by kind, what each person put in, a personal contribution summary and a claim pack PDF with receipt photos.
- **Organisations**: "Add many people" (paste a list; new people start at 0% so no bill is re-split), a PDF receipt for every confirmed payment, and a per-member monthly price for community circles (`saath_pricing.org_per_member`).
- **Event pass**: trip, event, memorial and fundraiser circles see the 90-day pass first.
- **Switches** (admin console → Setup): `care_paid_enabled` and `report_paid_enabled`, both off by default, so Care and the year report are free until you turn them on. Reading saved Care data always stays available.

## Public pages and the user guide

These are plain HTML files in `public/`, published with the web app at bengu.macronations.com:

| Page | File | What it is |
| --- | --- | --- |
| `/about.html` | `public/about.html` | The landing page people reach from macronations.com |
| `/guide.html` | `public/guide.html` | The user guide (manual), screen by screen, in English |
| `/guide.<lang>.html` | `public/guide.hi.html`, `.bn`, `.ne`, `.es`, `.fr`, `.pt` | The same guide in each app language |
| `/privacy.html` | `public/privacy.html` | Privacy policy |

**The guide is generated.** The text lives in `guide/body.<lang>.html` (one file per language); styles and scripts are shared in `guide/head.html` and `guide/tail.html`. After editing, run `python3 guide/build.py public` to rebuild all seven pages. Each page has a language menu; the English page opens the reader's saved or browser language automatically (add `?lang=en` to stay in English).

**Keep the guide current, in every language.** Every change to how Bengu works must update all seven `guide/body.*.html` files in the same change:
1. edit the section that describes the screen or feature (section ids such as `#money-trail` are linked from the app and must stay the same in every language);
2. add a dated line at the top of "What's new";
3. use the exact button and screen names the app shows in that language (from `src/lib/strings.<lang>.ts`).

The app opens the guide in the person's language from Profile ("How to use Bengu"), and the landing page from the welcome screen (`extra.guideUrl` and `extra.aboutUrl` in `app.json`).

## Where visitors come from

- **macronations.com** has a small "Bengu ↗" link beside "About MacroNations" at the bottom of the course portal, and a "Bengu · also from MacroNations" pill in the site footer. Each click is logged in MacroNations' own `page_views` table (course `saath`, event `open`) and shows on its super-admin Analytics tab as "Bengu Opens". The link carries `utm_source=macronations`, `utm_medium=portal|footer` and the MacroNations session id (`mn_sid`).
- **Bengu** counts its own visits with `public/saath-track.js` (about and guide pages) and `src/lib/visits.ts` (web app): source, medium, page, `mn_sid` and a random browser id. It uses no IP address, cookies or outside analytics (migration 016, table `saath_visits`). When a visitor creates a Bengu account, the source is saved once in `saath_signup_sources`.
- The admin console's Home tab shows "Where visitors come from · 30 days": visits, people and sign-ups by source.

## Admin console

Admins see a shield button on the home screen and an "Admin console" button in Profile (route `/admin`). It has five tabs:
- **Home:** AI spend today, this month and all time, with the daily cap and a 30-day chart; counts of people, circles, bills, scans, Plus circles and Plus requests; spend by feature; alerts; and a banner when Anthropic credit runs out.
- **Circles:** AI switch per circle (Auto / Always on / Off), grant 1, 3 or 12 months of Plus or revoke it, manual plan, the monthly AI allowance, automatic Bill Check, and archiving.
- **Plans:** open Plus requests (Grant / Decline) and the regional price table (edit or add a country).
- **People:** search everyone, and make someone an admin or remove admin access.
- **Settings:** feature switches (AI bill reading, AI in Bill Check, web price search, charge for AI), limits (including free trial reads), alerts and advanced AI settings. Changes apply to the next bill read or check.

Admins are listed in `saath_admins` (first admin: the owner). Every admin action goes through a SECURITY DEFINER function that refuses non-admins (migrations 013 and 014). The app never holds a service key.
