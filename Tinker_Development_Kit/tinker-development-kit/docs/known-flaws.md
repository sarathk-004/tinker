# Known flaws (audit of 2026-10-11)

Found by reading the code and probing it; fixed or open as marked. The principle behind all of them: **evidence before inference**. A connection or a component type is shown as fact only when something real says so.

| # | Flaw | Status |
|---|---|---|
| 1 | GitHub import invented every connection from what the components are | **Fixed**: only connections a file shows (Compose `depends_on`/environment, Kubernetes env, a service's own manifest) are drawn, each stored with its file (`basis: CODE`, `evidence`). |
| 2 | Dependency files pooled, so every service was linked to every store | **Fixed**: per-service manifests; a monorepo root manifest is ignored; a store only a root manifest names is shown unconnected. Up to 60 files are read (service manifests and Kubernetes manifests included). |
| 3 | An API Gateway and Web Client were "assumed" | **Fixed**: removed. |
| 4 | "Connect logically" guessed pairings (round-robin, last service consumes...) | **Mitigated**: its connections are marked `GUESS`: drawn dashed with a "guess" tag, a "Confirm all" bar, and the AI is told they are unverified. The engine itself is unchanged. |
| 5 | The AI-failure fallback repeated flaw 4 | **Mitigated** the same way. |
| 6 | Blueprints are fixed designs | **Mitigated**: their connections are `GUESS`. |
| 7 | Fixers choose components by position | **Mitigated**: their connections are `GUESS`. |
| 8 | Requirement fixes pick callers by name | **Mitigated**: `GUESS`. |
| 9 | Component type decided by any word in the name | **Fixed**: for components drawn as a service, only the technology, the icon and the last noun of the name count ("Job Board Service", "Cache Warmer", "Email Topic Sync" are services; "CI Pipeline" is tooling). |
| 10 | A component of unknown type had every connection judged wrong | **Fixed**: unknown types are not judged. |
| 11 | The web app had a second classifier (substring matches: "feedback" was a database) | **Fixed**: it now uses the shared classifier. |
| 12 | Requirements met by any name matching a word | Open. |
| 13 | Advisor rules use name patterns and my thresholds | Open. |
| 14 | Parser understands commands by patterns | Known limit. |
| 15 | The connection table is my opinion (API Gateway to DynamoDB is called wrong) | Open: needs a "keep this connection" override and a review against AWS patterns. |
| 16 | Scenario tests check the rules against themselves | Open: needs hand-checked real repositories as ground truth. |
| 17 | A model plan could be applied half: a wrong connection dropped from a plan that also removes one | **Fixed**: such a plan becomes a question. |
| 18 | The model is told heuristic facts are "always correct" | Open (wording; the unverified connections are now flagged). |
| 19 | Names from a repo or diagram go into model prompts | Open. |
| 20 | Unpushed commits; Supabase migrations LC49-LC56 not applied; open later-checks | Open. |
| 21 | `reset-ai-usage` run without confirming dev versus production; router not tested live (LC58) | Open. |
