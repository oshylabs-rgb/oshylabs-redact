# Oshy Labs Redact

Open-source redaction for information requests: FOI, subject access requests (SAR) and legal disclosure.

Status: prototype, version 0.4. Not yet audited. Do not use it on real case files until you have tested it yourself.

## What it does

- Takes in PDF, scanned PDF, Word and Outlook files
- Finds UK personal data, names and case terms, with OCR for scanned pages
- Optional AI review (needs your own Anthropic API key)
- Two-person approval before release
- True redaction: released files are rebuilt as flattened images, so hidden text and metadata are gone
- Audit log and a small API for case systems

## Try it

Open `index.html` through any static web server and press "Try with sample documents". The sample pack in `demo-pack/` is fictional.

## Run your own copy

1. Deploy this folder to Vercel (or any static host that runs the `api/` functions).
2. Create a Supabase project and run the files in `db/` in number order.
3. Set the variables listed in `.env.example`.
4. Replace the Supabase URL and publishable key at the top of `cloud.js` with your own.

## Licence

AGPL-3.0-only. See `LICENSE`. Third-party libraries and their licences are listed in `vendor/LICENSES.md`.

Copyright (c) 2026 Oshy Labs Ltd.
