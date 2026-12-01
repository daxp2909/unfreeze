# Unfreeze

Unfreeze turns a confusing letter, bill, or notice into a short, source-checked triage brief:
what the document is, whether action is needed, the next step, and the exact quotes behind each claim.

The whole front end is one static page, [`index.html`](index.html). It has no build step.
Everything it needs (styles, sample specimens, prompts, and logic) is inline in that file.

> Unfreeze is a reading aid, not legal, medical, or tax advice. Always check the original notice,
> and contact the sender if anything is unclear.

## Quick start

Open `index.html` in a browser. With no backend configured, the page runs in offline mode:
the built-in heuristic gives an estimate and says so on screen.

To use the AI analysis, configure the backend (below) and set the three values in the
`window.PUBLIC_CONFIG` block near the top of `index.html`:

| Field | What to put there |
| --- | --- |
| `SUPABASE_URL` | Your project URL, for example `https://<ref>.supabase.co` |
| `SUPABASE_ANON_KEY` | The project's **publishable/anon** key. Never put a service-role key in the page. |
| `EDGE_FUNCTION_NAME` | The function slug (`unfreeze-ai`) or the full function URL |

Publishing is a commit to the branch that serves the page.

## Backend (Supabase)

The page calls three things on Supabase. Their source lives in `supabase/`:

| Piece | Location | Purpose |
| --- | --- | --- |
| Model proxy | `supabase/functions/unfreeze-ai/index.ts` | Holds the model-provider key. Allow-lists models, caps sizes and output, and rate limits per client. **Draft: review before deploying.** |
| Access rules | `supabase/migrations/20261130000000_harden_anon_access.sql` | Anonymous clients can insert telemetry and reference records but cannot read them. Exact-code lookup goes through `get_unstuck_link`. Adds a 24-hour expiry and rate-limit table. |
| Tables | `pdlc_telemetry_events`, `ephemeral_unstuck_links` | Created outside this repo. The migration assumes the columns the page writes (`resume_code`, `verdict`, `plain_purpose`, `steps_json`, and so on). |

Deploy steps (Supabase CLI):

```bash
supabase link --project-ref <ref>
supabase db push                       # applies the migration
supabase secrets set ALLOWED_ORIGINS=https://daxp2909.github.io   # GROQ_API_KEY is already set
supabase functions deploy unfreeze-ai --no-verify-jwt
```

The function calls Groq and reads `GROQ_API_KEY`, which the project already has.
The migration needs review on your own project before you apply it. Confirm that the
`ephemeral_unstuck_links` and `pdlc_telemetry_events` columns match the migration.

## How the app stays honest

- **Verbatim quotes.** Every quote the model gives is checked against the pasted text. A "no action" verdict
  that cannot be backed by a matching quote is downgraded to "unverified / manual check".
- **Offline estimates are labelled.** When AI analysis is unavailable, the result is marked as an estimate.
- **Reference codes.** "Save 24h Reference" stores only the step checklist, with an expiry of 24 hours.
  Expired records are refused, both on the server and in the browser.

## Tests

```bash
npm install
npm test
```

- `tests/logic.test.js` loads the page's real logic (without the DOM code) and checks the triage rules,
  text cleaning, JSON parsing, and reference-code behavior. It also checks that the built-in specimens still pass the gates.
- `tests/page.smoke.test.js` runs the main flows in jsdom (offline analysis, save and resume, Escape, keyboard access).

Test files read `index.html` directly. The page stays the single source of truth, so tests need no separate copy.

## Known limits

- Scanned images are transcribed by a vision model, and the page can't check that transcript against the original.
- PDFs are not parsed in the browser. Paste the text or upload a page photo.
- Rate limiting in the Edge Function is per client IP. Put a CDN or WAF in front of it for stronger protection.
- The Edge Function and SQL are not deployed or exercised against a live Supabase project from this repo yet.

## License

All rights reserved. This code is not open source. No one may use, copy, modify, or distribute it without written permission from the owner.
