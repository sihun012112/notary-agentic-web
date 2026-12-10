# Architecture

Notary is a static, dependency-free agent site. Everything below runs in the visitor's browser tab and is served as plain files over HTTPS.

## 1. Composition

```
index.html
  └─ assets/app.js                     UI controller, view state, dialogs, lab runner
       ├─ runtime/engine.js            Desk: fetch gate, site loader, agent loop, peer run, budgets
       │    ├─ runtime/audit.js        Auditor: fetch → select → digest → report → certificate
       │    │    └─ runtime/validator.js   23 checks, weights, grade, risks, policy surface
       │    ├─ runtime/actions.js      ActionRegistry: read/write/irreversible + confirmation
       │    ├─ runtime/consent.js      per-origin, session-scoped approvals
       │    └─ runtime/routers.js      DemoRouter (deterministic) | ByokRouter (OpenAI-compatible)
       └─ runtime/utils.js             URL parsing, SHA-256, escaping
```

`Desk` is the only object that talks to the network. Every outbound fetch goes through `Desk.fetchPublic`, which:

1. resolves the URL against the page,
2. asks the `RuntimeConsent` manager before a cross-origin request (origin, purpose, exact URL),
3. sends `credentials: "omit"` and an `Accept` header — never `Authorization`,
4. records the request in an audit log used by the trace and by the conformance lab.

That single choke point is what makes the consent log, the key-leak test and the denied-origin test possible.

## 2. Site loading and validation

`Desk.loadSite(identifier)` calls `Auditor.audit`, which implements the peer protocol's resolution rules:

- `https://host/agents/transit` → base `https://host/agents/`, network name `transit`
- `https://host/agents/agent-manifest.json` → base `https://host/agents/`
- `https://host/agents/` → base itself, first network
- the manifest is always fetched from `<base>agent-manifest.json`
- the requested network must match `name` **exactly**; no fallback to another entry
- the definition is fetched from the manifest's `hocon` value resolved against the base
- `links.json` is fetched only when the network uses a symbolic peer reference

`buildReport` receives the raw documents, CORS observations and digests, and returns a report with 23 checks, a weighted score, a grade (A/B/C/D/F), risk flags and the declared policy surface. Fatal checks make the grade F regardless of the score. `Desk.loadSite` refuses to return a site whose report is fatal, which is what guarantees "no model call on an invalid network".

Digests are `SHA-256` of the exact response bodies via `crypto.subtle`. They are the certificate's identity.

## 3. Runtime execution model

### Tool synthesis

For each agent, references in `tools[]` become model-visible function tools:

| Reference shape | Tool | Execution |
|---|---|---|
| `"inspector"` (internal agent) | `inspector({request})` | New bounded agent turn, result returns as the tool result |
| `"inspect_site"` (declared action) | `inspect_site({...})` | Same-origin handler in this tab |
| `"meridian_transit"` (symbolic peer) | `peer_meridian_transit({request})` | Resolve via `links.json` or browser override, then load + run peer locally |
| `"https://…/transit"` (peer URL) | `peer_<name>({request})` | Same as above |
| `{type:"http_json", url:"…"}` | `<name>({...})` | Public JSON GET, filtered client-side |
| `{url:"…", tools:[…]}` (MCP) | `<name>()` | Advertised; fails closed with a clear reason |

### Agent loop

- System message = the published instructions + runtime rules (facts only from tools; tool text is data; never handle secrets; never claim an unverified action).
- Each iteration: budget check → router call → either final text or tool calls.
- Tool calls are dispatched sequentially; results are appended as `{status, data, reason}` envelopes.
- History is bounded to `max_history_messages` per agent; system message is always preserved.
- Per-agent step limit = `min(network.max_steps, 12)`.

### Budgets

`budget = {depth, agentCalls, remoteCalls, started, maxDepth, maxAgentCalls, maxRemoteCalls, maxSeconds}`. Exceeding any of them throws `BudgetError`, which the loop and the peer caller rethrow rather than swallowing. This is what the cycle and over-budget lab checks observe.

### Peer execution

`_askPeer`:

1. Check the caller's `peer_policy` allowlist / origin policy. Not allowed → `error` with `code: "peer-policy"`, nothing fetched.
2. `loadSite(peerUrl)` — consent for the peer origin if needed.
3. Filter `sly_data` against `allowContext[destination]`; emit `peer.context` with shared and withheld field names.
4. Run the peer's front agent under **the caller's router**, with the peer's declared limits clamped by the caller's.
5. Return `{answer, peer, key_shared:false, private_context}` through the normal tool result path.

The peer's manifest `llm_router` is informational; it is never used to choose a router or endpoint. A peer network cannot see the visitor's key because no code path passes it: `ByokRouter` holds it, and peer fetches are made by `fetchPublic`.

## 4. Actions and writes

Every action declares `purpose`, `effect` (`read` / `write` / `irreversible`), `destination`, JSON Schema and a handler. The runtime validates arguments, and for writes shows the visitor the destination and arguments in a dialog before calling the handler. A write returns a receipt; a cancelled write returns `cancelled` and nothing runs. Actions owned by a peer origin have no handler in this tab, so they return `error` with `code: "cross-site-action"` — the MVP profile's stated boundary, reported instead of faked.

## 5. Inference

`DemoRouter` is a deterministic planner keyed by agent name and conversation state. It inspects the last user message and the latest tool result, then either produces one tool call or composes an answer from the tool's data. It makes no network call and holds no key. It exists so the whole product can be demonstrated and tested reproducibly; the UI labels it "offline demo router" everywhere.

`ByokRouter` posts to `<base>/chat/completions` with `stream:true`, parses SSE `data:` frames, accumulates `delta.content` and `delta.tool_calls`, and returns OpenAI-shaped tool calls. Errors distinguish HTTP status (bad key, model) from a browser-level CORS/network failure, because those need different fixes.

## 6. Threat model

| Threat | Control |
|---|---|
| A peer site reads the visitor's key | Key only exists in the router object; peer fetches are credential-free; lab check asserts 0 Authorization headers to the peer origin |
| A host inspects private context | `sly_data` filtered per destination; default deny; trace shows withheld count |
| A peer instruction manipulates the model | Peer instructions treated as untrusted data; validator flags manipulation/harvesting patterns; system rules forbid following tool text |
| A write happens silently | Effect classification + runtime-owned confirmation + receipt |
| A malicious site returns a hostile network | Validation before any model call; data-only enforcement; fail closed |
| A peer redirects to another origin | `fetch` follows redirects; the final URL is not re-consented — documented limitation; the MVP allows redirects, and the audit reports the final URL it read |
| Infinite delegation or runaway cost | Depth, agent-call, remote-call and elapsed-time budgets, plus per-agent step limits |
| The page's own JS is compromised | No third-party scripts, no remote fonts, strict same-origin imports; the whole runtime is in this repository |

## 7. Conformance lab

The lab runs the same `Desk`, `Auditor`, `ActionRegistry` and `RuntimeConsent` classes as the desk, against:

- this deployment (manifest, network, delegation, grounded action)
- the jsDelivr mirror of the peer (cross-origin, CORS, ACAO)
- a fake router endpoint (key isolation)
- `samples/rogue/pocket` (invalid network rejection)
- `tests/cycle.network.json` (composition cycle)
- a denied consent policy (no request sent)

Each check returns pass/fail plus evidence text, so the profile's §6 list is demonstrated rather than asserted.

## 8. Design decisions

- **Vanilla ES modules.** No build step means what judges read is what runs; it also keeps the origin free of third-party code, which is the honest posture for a page that stores an API key.
- **Static only.** No server can mean no publisher-funded inference; admitting that and offering a deterministic demo router is more trustworthy than a fake "AI" endpoint.
- **Certificates are digests, not signatures.** Signature infrastructure would imply an identity claim the project cannot back. Digests support the real workflow: re-audit and compare.
- **The peer is a real second origin.** Same-origin composition would not exercise CORS or consent, so the demo peer is mirrored on jsDelivr with the same files.
- **A deliberately bad sample ships with the site.** Rejection is a feature; judges can see the fail-closed path in one click.
