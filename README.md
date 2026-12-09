# Vesica

**Investigate the evidence. Connect the dots. Challenge your conclusions.**

[Live demo](https://aarrumi3.github.io/vesica/demo/) · [Deploy your own](docs/DEPLOY.md) · [Roadmap](ROADMAP.md) · [Contribute](CONTRIBUTING.md)

Vesica is a free, open-source, self-hosted workspace for open-source intelligence (OSINT) investigations. It captures and fingerprints evidence, extracts entities and the relationships sources actually state, maps them in an interactive graph, and supports deductive, inductive and abductive reasoning, with every conclusion traceable to the passage it came from.

It runs as one Node.js process with an embedded SQLite database. There is no build step, no external database and no paid service. AI extraction is optional and uses your own key or a local model.

## Quick start

Requires Node.js 22.13 or newer (Node 24 LTS recommended).

```bash
npm install
npm start
```

Open http://127.0.0.1:3000. The first account you create becomes the administrator, and a fictional demo case is created so you can explore immediately.

With Docker:

```bash
cp .env.example .env    # set APP_SECRET at minimum
docker compose up -d
```

For a public deployment with HTTPS, see [docs/DEPLOY.md](docs/DEPLOY.md).

**Just want to look?** Try the live demo at https://aarrumi3.github.io/vesica/demo/ or download [`docs/demo/index.html`](docs/demo/index.html) and open it in any browser. It runs entirely in your browser with a fictional demo case; nothing is uploaded.

A single-file offline version (no server, no accounts, browser storage only) is built with `npm run build:standalone` and written to `dist/vesica-standalone.html`.

## What it does

### Investigation workspace
- **Cases.** Unlimited investigations with titles, descriptions, research questions, tags, status, archive, duplicate, import and export.
- **Evidence capture.** Paste text, upload files in bulk (PDF, PNG, JPEG, GIF, WebP, TIFF, HTML, text, CSV, JSON), or fetch a public web page. Each source keeps its URL or filename, collection time, publication date, a SHA-256 of the analyzed text, a SHA-256 of the original bytes, and the original file itself.
- **Extraction.** Deterministic rules find organizations, people, places, addresses, dates, amounts, domains and emails. Add your own regex rules for case numbers, registry IDs, wallet addresses and similar.
- **Relationships only where stated.** A link appears only when a sentence states one ("director of", "paid", "registered at", "shareholder of" and others). Names that merely appear together are kept separately as co-mentions and are never presented as connections.
- **Status on everything.** Each entity and relationship is a source claim, verified, disputed, rejected, an analyst hypothesis, or an AI interpretation, and reports keep them in separate sections.
- **Graph.** Interactive radial, force and ring layouts, type filters, search, path tracing between any two entities, analyst hypotheses, PNG export, and an accessible table view.
- **Timeline.** Event dates from the text, kept apart from publication and collection dates, with manual correction and exclusion.
- **Contradictions.** Conflicting registered addresses and incorporation, registration, founding and dissolution dates are shown side by side with their passages, timestamps and candidate explanations.
- **Tasks.** Rule-based next-step suggestions you can accept or dismiss, a task list and an activity log.
- **Reports.** Markdown report with methodology, evidence inventory and hashes, verified findings, unverified claims, AI interpretations, hypotheses, contradictions, timeline, reasoning and limitations. Save as PDF from the browser. JSON, CSV and timeline exports.

### Reasoning
- **Deductive.** A rule engine (universal instantiation, modus ponens, modus tollens) checks whether a conclusion follows from your premises, shows the derivation, flags unsourced premises as assumptions, suggests missing premises, detects inconsistent premises, and warns when a conclusion would affirm the consequent. No language model is involved.
- **Inductive.** Frequencies over structured data with Wilson 95% intervals, group comparisons, exceptions, small-sample warnings, and wording that refuses to generalize unless you state the rows were randomly sampled.
- **Abductive.** An analysis-of-competing-hypotheses matrix (after Heuer): rate each piece of evidence against each explanation, rank by fewest inconsistencies, identify non-diagnostic evidence, and record the test that would separate the explanations. The leading hypothesis is always labeled as not established.
- **Compare all.** The three methods side by side, without forcing them to agree.

### Server features
- **Accounts** with scrypt-hashed passwords and HTTP-only session cookies. The first user is the administrator.
- **Collaboration.** Add people to a case as editors or viewers. Changes sync live; simultaneous edits are detected and you choose whether to load the other version or keep yours.
- **Encrypted share links.** A copy of a case is encrypted in your browser with AES-GCM. The key travels only in the part of the link after `#`, which browsers never send to the server.
- **Public investigation lab.** Owners can publish a snapshot after two explicit confirmations. Anyone can explore a published challenge and apply their own reasoning; signed-in users can fork it and discuss specific entities, relationships, contradictions and hypotheses.
- **Discussions** anchored to the thing being discussed, for case members privately or in the lab publicly.
- **Contributor profiles** showing published challenges and lab participation.
- **Development space** with the roadmap, contribution guide, repository link and public feature requests with voting.
- **AI extraction (optional).** Anthropic or any OpenAI-compatible endpoint, including Ollama and LM Studio. You start every run and see what will be sent. Suggestions are kept only when the quoted passage appears word for word in the source; everything else is discarded and counted.
- **Public-data connectors.** Domain registration via RDAP, Internet Archive capture history, and Wikidata search. All keyless and free.
- **Administration.** Feedback triage and an audit log of sign-ins, case changes, ingestion, sharing, publishing, AI configuration and member changes.

## Implemented and planned

| Area | Status |
|---|---|
| Case management, evidence, hashes, originals, extraction, custom rules | Implemented |
| URL capture with SSRF protection and robots.txt, PDF text, image EXIF, bulk upload | Implemented |
| Graph, path tracing, hypotheses, timeline, contradictions, tasks, reports, exports | Implemented |
| Deductive, inductive, abductive and Compare all reasoning | Implemented |
| Accounts, members, live sync with conflict handling, encrypted share links | Implemented |
| Public lab, anchored discussions, profiles, feature requests, admin, audit log | Implemented |
| AI extraction with verbatim-quote validation; RDAP, Wayback, Wikidata connectors | Implemented |
| OCR for scanned PDFs and images | Implemented behind `OCR_ENABLED=1`; requires `npm install tesseract.js`, which downloads language data on first use. Not covered by the test suite. |
| Contradiction detection beyond addresses and incorporation-type dates | Planned |
| Character-level co-editing (CRDT); today edits are saved whole-case with conflict detection | Planned |
| Encryption of case data at rest on the server (today: use disk encryption) | Planned |
| Browser extension for one-click capture | Planned |
| Additional connectors (company registries, sanctions lists, certificate transparency) | Planned |
| Email notifications, password reset by email, SSO | Planned |

## Architecture

```
public/            Browser app, no build step
  engine.js        Extraction, contradictions, deduction, induction, ACH. Pure functions, shared with tests.
  app.js           Workspace UI. Runs alone in local mode (localStorage).
  platform.js      Server mode: accounts, sync, ingestion, AI, sharing, lab, discussions, profiles.
server/
  app.js           Express app, sessions, accounts, AI settings
  routes/cases.js  Cases, members, live updates (SSE), ingestion, originals, AI extraction, connectors
  routes/social.js Lab, discussions, profiles, encrypted shares, feedback, admin, development space
  ssrf.js          Guarded fetch: URL checks, DNS pinning, redirect validation, size and time limits, robots.txt
  ingest.js        Type sniffing, HTML (Readability), PDF (pdf.js), images (EXIF, optional OCR), blob store
  ai.js            Provider calls, prompt, verbatim validation
  connectors.js    RDAP, Internet Archive, Wikidata
  db.js            SQLite schema and migrations (node:sqlite)
  security.js      Passwords, sessions, CSRF guard, rate limits, security headers, key encryption
test/              Vitest unit and API tests; Playwright acceptance test
```

The analysis engine runs in the browser so a case responds instantly, and the same code runs in the test suite. The server stores each case as a versioned JSON document; writes carry the version they were based on, and a stale write gets HTTP 409 with the current version.

The stack differs from a Next.js/Prisma setup on purpose: a single process with no build step and an embedded database is easier to self-host, audit and run offline, which matters more for this audience than framework conventions.

## Configuration

All settings are environment variables. See [.env.example](.env.example) for the full list. The important ones:

| Variable | Default | Purpose |
|---|---|---|
| `PORT`, `HOST` | `3000`, `127.0.0.1` | Where the server listens |
| `DATA_DIR` | `./data` | Database, originals and the generated secret |
| `APP_SECRET` | generated | Encrypts stored API keys. Set it explicitly in production and back it up. |
| `COOKIE_SECURE` | `0` | Set to `1` behind HTTPS |
| `TRUST_PROXY` | `0` | Set to `1` behind a reverse proxy so rate limits see real client IPs |
| `ALLOW_REGISTRATION` | `1` | Set to `0` to close sign-ups after creating accounts |
| `ARCHIVE_ORIGINALS` | `1` | Keep original bytes of fetched and uploaded sources |
| `RESPECT_ROBOTS` | `1` | Refuse pages that robots.txt disallows |
| `REPO_URL` | empty | Repository link shown in the development space |
| `AI_ALLOW_PRIVATE_BASEURL` | `0` | Allow AI base URLs on private networks, for local models |
| `OCR_ENABLED` | `0` | Enable OCR (requires `tesseract.js`) |

## Costs

Vesica itself costs nothing to run beyond your server. It never calls a paid API unless you configure one and start a run yourself. AI providers bill you directly for the text you send; local models are free. The connectors are free public services; please use them at a polite rate.

## Tests

```bash
npm test                      # unit, security and API tests (Vitest)
npx playwright install chromium
npm run test:e2e              # browser acceptance test of the full workflow
```

The acceptance test follows the workflow in the build spec: sign in, create an investigation, import two documents, extract entities, open the relationships, inspect a source-linked relationship and verify it, check the contradiction, switch reasoning methods and test a deduction, create a task, and export a report, then reload to confirm everything persisted.

## Responsible use

Vesica is for investigating organizations, public records and matters of public interest. It does not and will not implement credential harvesting, access to private accounts, paywall or access-control bypasses, or covert tracking of private individuals. Respect site terms, applicable law and the people who appear in your evidence. See [docs/SECURITY.md](docs/SECURITY.md) for the security model and how to report vulnerabilities.

## License

Vesica is free software under the [GNU Affero General Public License v3.0 or later](LICENSE). If you run a modified version for others over a network, you must offer them its source code. See [docs/LICENSING.md](docs/LICENSING.md) for the reasoning.
