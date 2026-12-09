# Roadmap

Vesica is built around one idea: every conclusion should be traceable to the evidence behind it, and the uncertainty should stay visible. Priorities follow from that.

## Now

- **Better extraction coverage.** More relationship phrasings, coreference for "the company" and "its", and multilingual date and name patterns.
- **More contradiction types.** Conflicting officers, ownership percentages, amounts and locations, not only addresses and incorporation dates.
- **Graph at scale.** Clustering and progressive disclosure for cases with thousands of entities.

## Next

- **Browser extension** for one-click capture of the page you are reading, including screenshots and the exact selection.
- **Connectors** for company registries with open APIs, sanctions lists, certificate transparency logs and passive DNS sources with free tiers.
- **Case encryption at rest** with keys held by case members.
- **Live co-editing** of the same field by several people (CRDT), replacing whole-case conflict detection.

## Later

- **Reproducible investigations.** Export a case as a signed bundle that others can re-run: same sources, same hashes, same extraction and reasoning.
- **Methodology library.** Shared, versioned reasoning templates from the lab, such as beneficial-ownership tracing and procurement red flags.
- **Federation** between Vesica servers for lab challenges.

## How priorities are set

Feature requests on the Develop page are visible to everyone and can be voted on. Votes inform priorities but don't decide them alone: anything that weakens provenance, privacy or honest uncertainty will not ship, however popular.
