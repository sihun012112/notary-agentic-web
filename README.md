# Notary — a trust desk for the open agentic web

**An agent site that audits other agent sites.** Paste a URL; Notary fetches what that site publishes, validates it against the [Worldwide Agentic Web MVP profile 0.3](https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/worldwide_agentic_web_mvp_spec.md), grades the trust surface, and stamps a hash-pinned certificate. Then it can run the site's own agent network **in your browser, with your model**, without handing your key to anyone.

- **Live site:** https://sihun012112.github.io/notary-agentic-web/
- **Published manifest:** https://sihun012112.github.io/notary-agentic-web/agent-manifest.json
- **Network definition:** https://sihun012112.github.io/notary-agentic-web/networks/notary.network.json
- **Demo peer (different origin):** https://cdn.jsdelivr.net/gh/sihun012112/notary-agentic-web@main/peer/

Built for the [Cognizant Open Agentic Web Challenge](https://cognizant-agenticweb.devpost.com/). No framework, no build step, no server, no publisher key.

## Deployment

GitHub Pages serves this site from the **`gh-pages`** branch at `/`. `main` is the source of truth and `gh-pages` is kept identical to it on every release:

```shell
git push origin main
git push origin main:gh-pages
```

The site is a plain directory of files, so any static host (or `python3 -m http.server`) serves it unchanged.

---

## Why

The open agentic web makes agent behaviour public and executable in a normal browser: a manifest, a data-only network definition, and a runtime. That is powerful, and it is also a new question for the person on the other end — *should I let this site's agent act for me?*

Most agent sites answer "what can this agent do". Notary answers **"what does this agent site actually publish, is it loadable, and what does its policy surface say will happen to my data and my key?"** — before any model call, in the browser, with evidence you can re-check later.

The profile explicitly lists "a tool that helps agents find or trust each other" as a valid entry. Notary is that tool, and it is itself a conforming agent site, so it can be audited and called by other agents.

## What it does

1. **Audits a published agent site.** Fetch manifest → select the network by exact name (never substitute) → fetch the resolved network definition → check cross-origin readability → validate the graph → digest both files with SHA-256.
2. **Grades the trust surface** over 23 weighted checks in four groups: publication, references & execution, policy & safety, hygiene & integrity. Fatal flaws (missing manifest, invalid network, ambiguous front man, duplicate agents) reject the site with grade **F** before any model is called.
3. **Issues a certificate** — a human-readable card plus a machine-readable `notary.trust-card/1` JSON with both digests, the policy surface, every check and its evidence. Re-auditing later and comparing the digests tells you whether the site changed.
4. **Runs the audited site's agent network** in the visitor's browser, under the visitor's router, with consent for every third-party origin, private context denied by default, and bounded delegation/remote calls/time.
5. **Reaches a real cross-origin peer.** Meridian Line's timetable network is published on a different origin (jsDelivr mirror of the same repo) and is loaded through the profile's URL convention: `…/peer/agents/transit` → `…/peer/agents/agent-manifest.json`.
6. **Proves the MVP interoperability checks live** in the Conformance lab — including invalid-network rejection, cycle and budget stops, denied-origin refusal, and a key-leak test.

## Try it in 60 seconds

1. Open the live site. It audits itself on load and shows its own grade in the header.
2. Press **Audit** → **Meridian Line · peer**. Watch the consent card (different origin), the CORS check, and the SHA-256 digests.
3. In the desk, type *"Which train should I take from Gyeongju to Busan tomorrow morning?"* The peer's network runs locally; the trace shows two private fields withheld and the key never leaving the tab.
4. Press **Conformance lab → Run all checks** for the profile's §6 interoperability list.
5. Audit **QuickPocket · invalid sample** to see a grade-F rejection with the exact fatal checks.

No API key is needed: the default **offline demo router** is a deterministic, rule-based planner that calls the same real tools. To use real reasoning, open **Settings → Your own router** and enter any OpenAI-compatible base URL, model and key.

## Design of the trust model

| Signal | Why it matters | Where |
|---|---|---|
| Exact network selection | The profile forbids silently choosing another network when the requested name is absent | `network.select` check |
| Front man ambiguity | An agent site with two agents of the front man's name has no defined entry point | `network.front_man` |
| Unresolved references | A network that references a missing agent, action or peer cannot be executed as published | `network.refs` |
| Declarative-data only | Published behaviour must be inspectable data, not hidden code | `network.data_only` |
| Instruction scanning | Peer instructions are untrusted input to the caller's model; manipulation and credential-harvesting patterns lower the grade | `policy.injection` |
| Peer policy & consent | "Open to any origin" is a risk the visitor should see before delegating | `policy.peer` |
| Private context rules | Deny-by-default must be stated, not assumed | `policy.private` |
| Writes are classified | A write without a destination and a required confirmation cannot be trusted to a model | `actions.declared`, `actions.effects` |
| No publisher key | A credential in a public manifest is a red flag | `policy.model` |

A grade is **evidence, not a security audit**: it reports on public files at a point in time and on the policy surface they declare. The certificate is content-addressed with SHA-256, not signed — it proves what was read, not who wrote it. The UI says so everywhere the grade appears.

## Architecture

```
                    ┌──────────────────────────── caller origin ───────────────────────────┐
                    │  app.js  (desk · audit · lab · registry · docs)                      │
                    │                                                                      │
  visitor key ─────▶│  runtime/routers.js   DemoRouter | ByokRouter (OpenAI-compatible)     │
  (localStorage)    │            ▲                                                         │
                    │            │ messages + tool schemas                                 │
                    │  runtime/engine.js  ── validate before any model call                 │
                    │    ├─ agent loop, delegation, history bound                           │
                    │    ├─ consent gate ──────────────▶ third-party origins (per session)  │
                    │    ├─ private context filter (deny by default)                        │
                    │    ├─ budgets (depth · agents · remote · seconds)                     │
                    │    ├─ site actions ──▶ runtime/actions.js (confirm writes, receipts)  │
                    │    └─ peer loader ──▶ manifest → exact network → run locally          │
                    │  runtime/audit.js  ── fetch, CORS, SHA-256, case file                 │
                    │  runtime/validator.js ── 23 checks, weights, grade, risks             │
                    └───────────────┬──────────────────────────────┬───────────────────────┘
                                    │ public GETs                  │ public GETs
                          ┌─────────▼─────────┐          ┌─────────▼──────────────┐
                          │ this origin        │          │ peer origin (jsDelivr) │
                          │ agent-manifest.json│          │ agent-manifest.json    │
                          │ networks/*.json    │          │ transit.network.json   │
                          │ links.json         │          │ data/departures.json   │
                          └────────────────────┘          └────────────────────────┘
```

A run, in order:

1. **Consent** before any third-party fetch: origin, purpose, exact URL, what is sent. Approval is remembered per origin for this browser session only.
2. **Fetch + select + validate**. Invalid networks throw `ValidationError` with the report attached; the model is never called.
3. **Compose tools from data**: internal agents, declared site actions, symbolic peer links (resolved through `links.json` or a browser-local override), HTTP JSON capabilities, and MCP descriptors (advertised, fail closed without a bridge).
4. **Loop** with streaming, tool calls, delegation and result envelopes: `succeeded` / `error` / `cancelled` / `unknown`. The runtime, not the model, owns confirmation of writes.
5. **Peer run** in the same tab, under the caller's router and limits; the peer's manifest router is ignored; `sly_data` is filtered to explicitly allowed fields.
6. **Report** every origin contacted, agent and tool call, consent decision, budget and receipt in the trace, without secrets.

## Spec conformance

| MVP profile | Implementation |
|---|---|
| §2 Portable, data-only network definition | `networks/notary.network.json` (four agents, instructions, JSON Schema inputs, `max_steps`) |
| §2.1 Private context rules | `private_context` in the manifest, deny-by-default; filter in `_askPeer` |
| §3.1 Browser execution, validation before model call | `runtime/engine.js` + `runtime/validator.js` |
| §3.1 Grounded capabilities, site actions, confirmation, receipts | `runtime/actions.js` (4 actions, effects, destination, schemas) |
| §3.1 Fail closed, accurate outcomes, bounded execution | Result envelopes, budget checks, `BudgetError` |
| §3.2 Peer loading by URL convention, exact name match, consent per hop | `Desk.loadSite` / `_askPeer`; peer at `peer/agents/transit` |
| §3.3 Manifest, network, `links.json`, CORS | root files; GitHub Pages and jsDelivr both send `Access-Control-Allow-Origin: *` |
| §3.4 Browser origin rules | cross-origin GETs use `credentials: omit`, no auth headers |
| §4 Pluggable inference | `DemoRouter` (no key) and `ByokRouter` (streaming, function calling); key attached only to the chosen router |
| §5 Untrusted peer instructions, explicit destinations, consent, fail closed | `policy.injection` check, consent dialog, `RuntimeError` codes |
| §6 MVP interoperability checks | **Conformance lab** — 10 checks run live |
| §7 Extensions | Content-addressed certificates, Registry with re-verification, peer binding overrides |

## Security & privacy

- **No publisher key, no server.** Nothing on this site can spend money or hold a credential.
- **BYOK only.** Your key is stored in this origin's `localStorage`, attached only to the router request, never to a peer, a manifest, a URL or a trace. Settings has a delete button. The page loads no third-party scripts or fonts, so the key shares an origin with the code you can read in this repository.
- **Private context is deny-by-default.** `visitor_name` and `booking_code` live in the desk; a peer sees only the request text unless you allow a named field for that exact destination.
- **Cross-site actions are refused, not invented.** Meridian's `hold_seat` is declared by the peer; the runtime reports that it has no handler here, that nothing ran, and that booking stays on Meridian's own page.
- **Certificates are content-addressed, not signed.** They bind a grade to exact file digests so a later change is visible. They do not assert operator identity.

## Repo layout

```
agent-manifest.json          published manifest (networks, router, peer policy, limits, actions)
links.json                   publisher peer bindings (meridian_transit)
networks/notary.network.json resolved, data-only agent graph
runtime/engine.js            browser runtime (validation gate, loop, consent, peers, budgets)
runtime/validator.js         23 checks and the scoring model
runtime/audit.js             fetch/CORS/digest/case + certificate builder
runtime/actions.js           same-origin actions with effects, destinations, confirmation
runtime/routers.js           offline demo planner + OpenAI-compatible router
runtime/consent.js           per-origin, session-scoped consent
assets/                      UI (index.html, styles.css, app.js)
peer/                        Meridian Line demo agent site (own manifest + network + data)
samples/rogue/               deliberately invalid, manipulative sample (grade F)
tests/cycle.network.json     composition-cycle fixture
registry.json                seed certificates produced at build time
```

## Run locally

```bash
git clone https://github.com/sihun012112/notary-agentic-web
cd notary-agentic-web
python3 -m http.server 8080
# open http://localhost:8080/
```

GitHub Pages serves public artifacts with `Access-Control-Allow-Origin: *`, so peers can read them. `python3 -m http.server` does not send CORS headers; the local peer still works because it is same-origin. For a cross-origin test locally, serve the peer from a second port with CORS, or use the jsDelivr mirror the live site uses.

## Known limits

- A grade is not a security audit; server-side behaviour is out of reach.
- CORS failures surface as an explicit unreachable/blocked result, never as a silent pass.
- MCP is advertised but unavailable in this static deployment: no bridge, so those calls fail closed.
- The offline demo router is a deterministic planner, labelled as such; use BYOK for real reasoning.
- Neither Meridian Line nor its timetable is real.

## Built with

Vanilla HTML/CSS/ES modules, JSON, Web Crypto (SHA-256), fetch, `<dialog>`. No dependencies, no build step, no analytics. MIT licensed. Screenshots and a demo video live in the Devpost submission.

Written by **유시훈** ([@sihun012112](https://github.com/sihun012112)) for the Open Agentic Web Challenge, December 2026.
