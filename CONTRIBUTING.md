# Contributing

1. Work on a branch; `main` is protected. Open a pull request using the template.
2. Run `npm run verify` before pushing; the same checks run in CI.
3. Use synthetic data only. Do not write clinical content (thresholds, doses, scores, pathway logic); it comes only from released, clinician-approved packages.
4. Keep business code free of vendor SDKs. Put provider code in a `packages/adapters-*` package behind a port with a declared capability descriptor.
5. A new dependency needs a reason in the pull request and an entry in `.architecture.json`.
6. Changes that touch audit, configuration, ports or package lifecycle need review from the owners in `.github/CODEOWNERS`.
7. Unknown is not normal: never treat missing, stale, conflicting or invalid input as a negative or normal result.
