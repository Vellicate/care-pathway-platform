# Synthetic data policy

Applies to every environment except production, and to production until the real-data gate (master prompt section 1A) is passed. Today there is no production environment.

- **Allowed:** generated patients with reserved identifier ranges, obviously artificial names, example domains for email, and package files marked unapproved.
- **Forbidden:** real patient information, real staff personal data, real credentials, Aadhaar, ABHA or phone numbers of real people, and clinical documents from real patients, in code, tests, fixtures, logs, issues, pull requests and screenshots.
- **The application enforces it:** configuration refuses real data outside production, requires a gate reference even in production, shows the "TEST: synthetic data only" banner on every response, and refuses a free-tier AI provider with real data.
- **The pipeline enforces it:** `npm run synthetic-scan` fails on real-looking identifiers, contacts and secrets.
- **If you find real data:** stop, tell the security lead, do not copy it elsewhere, and remove it from history.
- **Unapproved clinical corpus:** the Word files supplied for pathway analysis are unapproved test material with unknown source and licence (decision D51). They are not stored in this repository.
