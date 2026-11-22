## What and why

## Checklist (all must be true)

- [ ] Synthetic data only: no real patient data, credentials, or personal identifiers in code, tests, fixtures, or screenshots
- [ ] No clinical content authored here (no thresholds, doses, scores, or pathway logic written by the agent or the developer)
- [ ] Tests added or updated (positive, negative, permission and failure cases); `npm run verify` passes locally
- [ ] No vendor SDK in business code; any new dependency is justified and added to `.architecture.json`
- [ ] Hazard log, threat model or decision record updated if this changes behaviour (link below)
- [ ] The change keeps "unknown is not normal" and "support, never decide"

Links (requirement IDs, decision IDs, hazard IDs):
