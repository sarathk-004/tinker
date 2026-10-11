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
| 15 | The connection table is my opinion (API Gateway to DynamoDB was called wrong) | **Mitigated**: "Keep this connection" (stored as `accepted` on the connection; the advisor and tinker stop raising it, and it can be taken back); direct service integrations (API Gateway to a NoSQL table, storage or a third-party API) are now unusual, not wrong. The rest of the table is still unreviewed against reference architectures. |
| 16 | Scenario tests check the rules against themselves | **Mitigated**: `server/test/ground-truth` holds recorded snapshots of 7 real repositories and the real connections of each, checked by hand. tinker must draw no connection that is not real (all 7 pass: 0 invented) and a recall floor is held per repository. The scenario tests still only prove consistency. |
| 17 | A model plan could be applied half: a wrong connection dropped from a plan that also removes one | **Fixed**: such a plan becomes a question. |
| 18 | The model is told heuristic facts are "always correct" | Open (wording; the unverified connections are now flagged). |
| 19 | Names from a repo or diagram go into model prompts | Open. |
| 20 | Unpushed commits; Supabase migrations LC49-LC56 not applied; open later-checks | Open. |
| 21 | `reset-ai-usage` run without confirming dev versus production; router not tested live (LC58) | Open. |

## What the real-repository tests show (2026-10-11)

| Repository | Connections drawn | Invented | Real connections found | Rule-based guesses on the same components |
|---|---|---|---|---|
| example-voting-app | 4 | 0 | 4 of 4 | 43% real |
| Online Boutique (microservices-demo) | 25 | 0 | 17 of 17 | 11% real |
| Spring Petclinic microservices | 23 | 0 | 17 of 22 | 48% real |
| Mastodon | 7 | 0 | 6 of 6 | 71% real |
| Bank of Anthos | 7 | 0 | 5 of 11 | 11% real |
| full-stack-fastapi-template | 3 | 0 | 2 of 5 | 43% real |
| Sock Shop | 1 | 0 | 1 of 14 | 17% real |

Reading configuration is precise and incomplete: what it draws is real, and it misses what only the code shows (Sock Shop resolves addresses by DNS name in code; Bank of Anthos gives its frontend one shared ConfigMap of addresses; Traefik routes by labels). The rule-based guesses are 11 to 71 percent real, which is why they are marked as guesses and never drawn as facts. What it found while being built: `com.auth0:java-jwt` read as the Auth0 service, a load generator's `flask-login` read as the system's sign-in, one PostgreSQL component for two databases, a shared ConfigMap read as eleven calls.
