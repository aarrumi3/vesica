# Contributing to Vesica

Thank you for helping. Investigators, analysts, journalists, researchers and developers are all welcome, and you don't need to write code to contribute.

## Ways to help

- **Investigate with it and tell us where it fails.** Reasoning errors and missed relationships are the most valuable reports. Use the Develop page or open an issue with the sentence that was misread (fictional or public material only).
- **Publish a lab challenge** built from fictional or public-interest material so others can practice.
- **Improve extraction rules** in `public/engine.js`. Add a test in `test/engine.test.js` showing the sentence that now works.
- **Add a connector** in `server/connectors.js` for a free, public data source. It must go through `safeFetch`, return a plain-language summary, and say what the result does not prove.
- **Improve documentation**, especially methodology notes on how to reason with the tool.

## Development setup

```bash
npm install
npm run dev          # restarts on changes, http://127.0.0.1:3000
npm test             # must pass before a pull request
npm run test:e2e     # browser acceptance test (run: npx playwright install chromium)
```

There is no build step. The browser loads `public/engine.js`, `public/app.js` and `public/platform.js` directly.

## Principles for changes

1. **Provenance first.** Anything shown as a fact must link to the passage it came from. Never add a code path that creates relationships from co-occurrence alone.
2. **No invented certainty.** Don't add confidence scores without a defensible method behind them. Label inference as inference.
3. **Private by default.** Nothing leaves a user's case without an explicit action they understand.
4. **No paid dependencies in the core.** Optional integrations must be opt-in and must say they may cost money.
5. **Small, tested pull requests.** One change per pull request, with tests for logic changes.

## What we won't accept

Features for credential harvesting, accessing private accounts, bypassing paywalls or access controls, scraping that ignores robots.txt or rate limits, or tracking private individuals. See `docs/SECURITY.md`.

## Code style

Plain modern JavaScript (ES modules on the server, classic scripts in the browser), two-space indentation, no framework in the browser. Keep user-facing text plain and specific: say what happened and what to do next.

## Credit

Contributors are credited in release notes and can link their profile on any Vesica server's contributor page.
