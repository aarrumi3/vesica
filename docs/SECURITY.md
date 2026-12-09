# Security model

Vesica handles untrusted content (web pages, documents, images, model output) and sensitive work (investigations). This document describes what it defends against and what it leaves to you.

## Reporting a vulnerability

Please report security issues privately through the repository's security advisory feature rather than a public issue. Include steps to reproduce and the version or commit.

## Data access

- Cases are private to their owner. Members are added explicitly as editors or viewers. Users without access get 404, so case IDs are not confirmed to outsiders.
- Original files are served only to case members, always as downloads (`Content-Disposition: attachment`) with a sandboxing CSP, so an uploaded HTML or SVG file cannot run script in Vesica's origin.
- Publishing to the lab requires two explicit confirmations and publishes a snapshot. Activity logs, dismissed suggestions and original-file references are removed; tasks are excluded unless chosen.
- Encrypted share links are encrypted in the browser with AES-256-GCM. The key is in the URL fragment, which browsers do not send to servers, so the server stores ciphertext it cannot read. Anyone holding the full link can read the copy until it expires or is revoked.

## Accounts and sessions

- Passwords are hashed with scrypt (N=16384, r=8, p=1) and a per-user salt. Login timing is equalized for unknown usernames.
- Sessions use 256-bit random tokens in HTTP-only, SameSite=Lax cookies, stored server-side only as SHA-256 hashes. Changing a password ends the user's other sessions.
- Rate limits apply to sign-in, registration, ingestion, AI calls, sharing, comments and feedback.

## Cross-site attacks

- Every state-changing API request must carry a custom `x-vesica` header, which a cross-site page cannot send without a CORS preflight that the server never grants. If an `Origin` header is present it must match the host.
- A strict Content-Security-Policy allows scripts only from Vesica's own origin, blocks framing, and limits connections to the same origin. The app uses no inline scripts.
- All user-supplied and extracted text is escaped before being inserted into the page.

## Server-side request forgery

URL capture, connectors and AI calls go through one guarded fetch:

1. Only `http` and `https`, no embedded credentials, ports 80 and 443 only.
2. Hostnames such as `localhost`, `*.local` and `*.internal` are refused.
3. Every DNS answer is checked against loopback, private, link-local (including cloud metadata at 169.254.169.254), carrier-grade NAT, multicast, reserved, IPv6 unique-local, IPv4-mapped and NAT64 ranges. The connection is pinned to the vetted address, which defeats DNS rebinding.
4. Redirects are followed manually, at most five, and each target is checked again.
5. Responses are capped by size and time.

AI base URLs on private networks (for local models) are allowed only when the administrator sets `AI_ALLOW_PRIVATE_BASEURL=1`.

## Untrusted documents

- File types are determined from content (magic bytes), not from the name or declared type. Executables and other binaries are rejected.
- HTML is parsed without executing it; scripts, iframes and embeds are removed before text extraction.
- PDFs are parsed by pdf.js with `eval` disabled and font loading off, with a page limit.
- Extracted text is capped in size.

## Language models and prompt injection

Documents are often written to manipulate whoever reads them, including models.

- The model is told the document is untrusted data and that instructions inside it must not be followed.
- The model's output is never executed and never used as instructions to Vesica.
- Output is parsed as JSON and validated: entity types must be on an allow-list, each entity's quote must appear verbatim in the source and contain the entity name, and each relationship's quote must appear verbatim and contain both names. Everything else is dropped and counted.
- Surviving suggestions are labeled as AI interpretations until a person verifies them.

Validation guarantees traceability, not truth: a model can still misread a real passage. That is why AI suggestions never become verified on their own.

## Credentials for third-party services

- API keys are encrypted at rest with AES-256-GCM using a key derived from `APP_SECRET`.
- Keys are never returned to the browser after saving; only the last four characters are shown.
- No model is called without the user starting the run and seeing what will be sent.

## Respecting sources and people

- robots.txt is honored by default for page capture.
- The fetcher identifies itself with a descriptive User-Agent.
- Vesica does not implement and will not accept contributions that implement credential harvesting, access to private accounts, paywall or authentication bypass, or covert tracking of private individuals.

## What is out of scope

- Case content is stored unencrypted inside SQLite. Use full-disk encryption on the host.
- Anyone with administrator access to the server, or to its backups, can read all cases.
- Vesica cannot verify that a source is authentic. Hashes prove a file has not changed since capture, not that it was genuine when captured.
