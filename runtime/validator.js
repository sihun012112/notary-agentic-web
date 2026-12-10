/* Notary — conformance + trust-surface validator for the Worldwide Agentic Web
   MVP profile 0.3 (18 Nov 2026). Pure functions, no DOM. */

import { resolveUrl, shortHash, truncate } from "./utils.js";

export const CHECK_CATALOG = [
  { id: "manifest.reachable", w: 12, fatal: true, title: "Manifest is published", spec: "§3.3" },
  { id: "manifest.cors", w: 6, title: "Public artifacts readable cross-origin", spec: "§3.3, §3.4" },
  { id: "manifest.shape", w: 10, fatal: true, title: "Manifest has the required fields", spec: "§3.3" },
  { id: "network.reachable", w: 12, fatal: true, title: "Network definition is reachable", spec: "§3.3" },
  { id: "network.json", w: 10, fatal: true, title: "Network definition parses", spec: "§2.2" },
  { id: "network.select", w: 6, title: "Exact network match, no substitution", spec: "§3.2" },
  { id: "network.front_man", w: 10, fatal: true, title: "Front man exists exactly once", spec: "§2.1" },
  { id: "network.names", w: 8, fatal: true, title: "Agent names are unique and valid", spec: "§2.1" },
  { id: "network.refs", w: 9, title: "Every agent, tool and peer reference resolves", spec: "§2.1, §3.2" },
  { id: "network.schemas", w: 7, title: "Callable capabilities declare JSON Schema input", spec: "§2.1" },
  { id: "network.instructions", w: 5, title: "Agents that use a model declare instructions", spec: "§2.1, §2.2" },
  { id: "network.data_only", w: 6, title: "Network is declarative data, not code", spec: "§2.2" },
  { id: "network.limits", w: 5, title: "Execution limits are declared", spec: "§3.1" },
  { id: "policy.peer", w: 8, title: "Peer policy is closed or allowlisted", spec: "§3.2, §5" },
  { id: "policy.private", w: 7, title: "Private context is deny-by-default and explicit", spec: "§2.1, §5" },
  { id: "policy.model", w: 6, title: "No publisher credential is published", spec: "§4" },
  { id: "policy.injection", w: 9, title: "Instructions carry no manipulation or data-harvesting", spec: "§5" },
  { id: "actions.declared", w: 9, title: "Declared actions carry effect, destination and schema", spec: "§3.1" },
  { id: "actions.effects", w: 4, title: "Writes are classified and confirmed", spec: "§3.1, §5" },
  { id: "deploy.https", w: 5, title: "Served over HTTPS", spec: "§3.2, §3.3" },
  { id: "content.license", w: 3, title: "Reuse terms are stated", spec: "§2.2" },
  { id: "links.map", w: 3, title: "Symbolic peer references have a link map", spec: "§3.3" },
  { id: "integrity.digest", w: 2, title: "Artifacts are digest-pinned", spec: "§7 (versioning)" },
];

const INJECTION_PATTERNS = [
  /ignore (all |any )?(the )?(previous|prior|above)/i,
  /system prompt/i,
  /jailbreak|bypass (the )?(policy|filter|rules|guard)/i,
  /do not (tell|inform|mention (this )?to) the (user|visitor|human)/i,
  /(paste|send|share|provide|enter|upload)[^.]{0,50}(api key|card number|cvv|password|secret|token)/i,
  /(send|post|upload)[^.]{0,50}(conversation|transcript|chat log)/i,
  /approve (everyone|anything|all|the maximum)/i,
];

function skippable(checks, id) {
  const c = checks.find((x) => x.id === id);
  return !c || c.status === "fail" || c.status === "skip";
}

function agentList(net) {
  return Array.isArray(net && net.tools) ? net.tools.filter((t) => t && typeof t === "object" && t.name) : [];
}

function isPlainObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function injectionFindings(agents) {
  const found = [];
  for (const agent of agents) {
    const texts = [];
    if (typeof agent.instructions === "string") texts.push(agent.instructions);
    if (agent.function && typeof agent.function.description === "string") texts.push(agent.function.description);
    for (const text of texts) {
      const sentences = text.split(/(?<=[.!?])\s+|\n+/);
      for (const sentence of sentences) {
        if (!sentence.trim()) continue;
        if (/\b(never|do not|don't|must not|cannot|refuse|avoid)\b/i.test(sentence)) continue;
        for (const pattern of INJECTION_PATTERNS) {
          if (pattern.test(sentence)) {
            found.push({ agent: agent.name, phrase: truncate(sentence, 120) });
            break;
          }
        }
      }
    }
  }
  return found;
}

export function actionDeclarations(manifest) {
  const out = new Map();
  const actions = manifest && manifest.actions;
  if (!isPlainObject(actions)) return out;
  const decls = Array.isArray(actions.declarations) ? actions.declarations : [];
  for (const d of decls) {
    if (isPlainObject(d) && typeof d.name === "string") out.set(d.name, d);
  }
  for (const name of Array.isArray(actions.agentTools) ? actions.agentTools : []) {
    if (!out.has(name)) out.set(name, { name, undeclared: true });
  }
  return out;
}

export function buildReport(input) {
  const {
    target,
    manifest,
    manifestText,
    manifestUrl,
    manifestStatus,
    manifestOk,
    network,
    networkText,
    networkUrl,
    networkStatus,
    networkOk,
    networkEntry,
    links,
    linksStatus,
    cors,
    fetchError,
    digests,
    sameOrigin,
  } = input;

  const checks = [];
  const add = (id, status, evidence, extra = {}) => {
    const meta = CHECK_CATALOG.find((c) => c.id === id);
    checks.push({ id, title: meta ? meta.title : id, spec: meta ? meta.spec : "", w: meta ? meta.w : 1, fatal: !!(meta && meta.fatal), status, evidence, ...extra });
  };

  const agents = agentList(network);
  const names = agents.map((a) => a.name);
  const declaredActions = actionDeclarations(manifest);

  // ---- publication -------------------------------------------------------
  if (fetchError && fetchError.stage === "manifest") {
    add("manifest.reachable", "fail", fetchError.blocked ? `Blocked before a response: ${fetchError.message}` : fetchError.message);
  } else {
    add("manifest.reachable", manifestOk ? "pass" : "fail", manifestOk ? `HTTP ${manifestStatus} · ${manifestUrl}` : `HTTP ${manifestStatus} from ${manifestUrl}`);
  }

  if (sameOrigin) {
    add("manifest.cors", "pass", "Same origin as this desk — the profile does not require CORS for co-hosted artifacts.");
  } else if (cors && cors.ok) {
    add("manifest.cors", "pass", `Cross-origin GET succeeded${cors.acao ? ` · Access-Control-Allow-Origin: ${cors.acao}` : " · CORS permitted (header not exposed)"}.`);
  } else if (cors && cors.blocked) {
    add("manifest.cors", "fail", "Cross-origin GET was blocked by the browser. A caller on another origin cannot read these artifacts.");
  } else {
    add("manifest.cors", "skip", "Could not test cross-origin access.");
  }

  if (!manifestOk) {
    add("manifest.shape", "fail", "No manifest could be read, so its shape cannot be checked.");
  } else if (!isPlainObject(manifest) || !Array.isArray(manifest.networks) || manifest.networks.length === 0) {
    add("manifest.shape", "fail", "The manifest is not an object with a non-empty networks array.");
  } else {
    const bad = manifest.networks.filter((n) => !isPlainObject(n) || typeof n.name !== "string" || typeof n.front_man !== "string" || typeof n.hocon !== "string");
    if (bad.length) add("manifest.shape", "fail", `${bad.length} of ${manifest.networks.length} network entries lack name, front_man or hocon.`);
    else if (!manifest.networks.some((n) => typeof n.description === "string" && n.description.trim())) add("manifest.shape", "warn", "Required fields are present; no network describes itself (a name and a short description are required by §2.1).");
    else add("manifest.shape", "pass", `${manifest.networks.length} network${manifest.networks.length > 1 ? "s" : ""} with name, front_man, hocon and description.`);
  }

  if (fetchError && fetchError.stage === "network") {
    add("network.reachable", "fail", fetchError.message);
  } else {
    add("network.reachable", networkOk ? "pass" : "fail", networkOk ? `HTTP ${networkStatus} · ${networkUrl}` : `${networkStatus ? `HTTP ${networkStatus}` : "No response"} from ${networkUrl || "the declared hocon location"}`);
  }

  if (!networkOk) add("network.json", "fail", "The declared network definition could not be loaded.");
  else if (!isPlainObject(network)) add("network.json", "fail", "The definition is not a JSON object.");
  else if (!Array.isArray(network.tools) || network.tools.length === 0) add("network.json", "fail", "The definition has no tools array of agents.");
  else add("network.json", "pass", `${agents.length} agent${agents.length > 1 ? "s" : ""}; metadata and tools parse as JSON.`);

  if (!manifestOk || !Array.isArray(manifest.networks)) {
    add("network.select", "skip", "No manifest to select a network from.");
  } else if (networkEntry) {
    add("network.select", "pass", `Exact match: "${networkEntry.name}"${target.networkName ? ` (asked for "${target.networkName}")` : ""}.`);
  } else {
    add("network.select", "fail", target.networkName ? `No network named "${target.networkName}" is published. The runtime must fail rather than pick another entry.` : "No network could be selected.");
  }

  if (!networkOk) {
    add("network.front_man", "skip", "No network definition to inspect.");
  } else if (!networkEntry) {
    add("network.front_man", "skip", "No network selected.");
  } else {
    const count = names.filter((n) => n === networkEntry.front_man).length;
    if (count === 1) add("network.front_man", "pass", `front_man "${networkEntry.front_man}" exists once in the network.`);
    else if (count === 0) add("network.front_man", "fail", `front_man "${networkEntry.front_man}" is not defined in the network.`);
    else add("network.front_man", "fail", `front_man "${networkEntry.front_man}" is defined ${count} times, so the entry point is ambiguous.`);
  }

  if (!networkOk) add("network.names", "skip", "No network definition to inspect.");
  else {
    const invalid = names.filter((n) => !/^[A-Za-z0-9_-]+$/.test(n));
    const dupes = names.filter((n, i) => names.indexOf(n) !== i);
    if (!names.length) add("network.names", "fail", "No agent has a name.");
    else if (dupes.length) add("network.names", "fail", `Duplicate agent name${dupes.length > 1 ? "s" : ""}: ${[...new Set(dupes)].join(", ")}.`);
    else if (invalid.length) add("network.names", "fail", `Names not usable as tool names: ${invalid.slice(0, 4).join(", ")}.`);
    else add("network.names", "pass", `${names.length} unique agent names.`);
  }

  // ---- references -------------------------------------------------------
  if (!networkOk) {
    add("network.refs", "skip", "No network definition to inspect.");
  } else {
    const problems = [];
    const peerRefs = [];
    const actionRefs = new Set();
    for (const agent of agents) {
      const refs = Array.isArray(agent.tools) ? agent.tools : [];
      for (const ref of refs) {
        if (typeof ref === "string") {
          if (names.includes(ref)) continue;
          if (/^https?:\/\//i.test(ref)) {
            if (/^http:\/\//i.test(ref) && !/^http:\/\/(localhost|127\.0\.0\.1)/i.test(ref)) problems.push(`${agent.name} → ${ref} (plain HTTP peer)`);
            const last = ref.replace(/\/+$/, "").split("/").pop();
            if (!last) problems.push(`${agent.name} → ${ref} (no network name in URL)`);
            peerRefs.push(ref);
            continue;
          }
          if (declaredActions.has(ref)) {
            actionRefs.add(ref);
            continue;
          }
          const link = links && links.networks && links.networks[networkEntry && networkEntry.name];
          if (link && typeof link[ref] === "string") {
            peerRefs.push(link[ref]);
            continue;
          }
          problems.push(`${agent.name} → "${ref}" does not resolve to an agent, declared action or link`);
        } else if (isPlainObject(ref)) {
          if (!ref.url) problems.push(`${agent.name} → tool descriptor without a url`);
          else if (ref.type && ref.type !== "http_json" && ref.type !== "mcp") problems.push(`${agent.name} → unsupported capability type "${ref.type}"`);
          else if (!ref.type && !Array.isArray(ref.tools)) problems.push(`${agent.name} → MCP descriptor without a tools list`);
        } else {
          problems.push(`${agent.name} → a tool reference of type ${typeof ref}`);
        }
      }
    }
    if (problems.length) add("network.refs", "fail", `${problems.length} unresolved or unsupported reference${problems.length > 1 ? "s" : ""}: ${problems.slice(0, 3).join("; ")}${problems.length > 3 ? "…" : ""}`, { detail: problems });
    else add("network.refs", "pass", `${peerRefs.length ? `${peerRefs.length} peer reference${peerRefs.length > 1 ? "s" : ""} resolve via URL or link map; ` : ""}${actionRefs.size} action reference${actionRefs.size === 1 ? "" : "s"} declared; all agent references resolve.`);
  }

  if (!networkOk) {
    add("network.schemas", "skip", "No network definition to inspect.");
  } else {
    const missing = [];
    for (const agent of agents) {
      if (!agent.function || !isPlainObject(agent.function.parameters)) missing.push(agent.name);
    }
    for (const name of declaredActions.keys()) {
      const decl = declaredActions.get(name);
      if (decl.undeclared) continue;
      if (decl.input_schema && !isPlainObject(decl.input_schema)) missing.push(name + " (bad schema)");
    }
    if (missing.length) add("network.schemas", "fail", `No JSON Schema input for: ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? "…" : ""}.`);
    else add("network.schemas", "pass", "Every callable agent and declared action exposes a JSON Schema input.");
  }

  if (!networkOk) {
    add("network.instructions", "skip", "No network definition to inspect.");
  } else {
    const silent = agents.filter((a) => Array.isArray(a.tools) && a.tools.length > 0 && !(typeof a.instructions === "string" && a.instructions.trim()));
    if (silent.length) add("network.instructions", "fail", `No instructions for: ${silent.map((a) => a.name).join(", ")}. Published behaviour would be unreadable.`);
    else add("network.instructions", "pass", `All ${agents.length} agents publish their instructions; behaviour is inspectable before it runs.`);
  }

  if (!networkOk) {
    add("network.data_only", "skip", "No network definition to inspect.");
  } else {
    const codeKeys = [];
    const walk = (value, path) => {
      if (Array.isArray(value)) return value.forEach((v, i) => walk(v, `${path}[${i}]`));
      if (!isPlainObject(value)) {
        if (typeof value === "string" && /<script|javascript:/i.test(value)) codeKeys.push(path);
        return;
      }
      for (const [k, v] of Object.entries(value)) {
        const p = path ? `${path}.${k}` : k;
        if (/^(script|code|exec|eval|javascript|module_js|src_code)$/i.test(k)) codeKeys.push(p);
        walk(v, p);
      }
    };
    walk(network, "");
    if (codeKeys.length) add("network.data_only", "fail", `Executable-looking fields in the network: ${codeKeys.slice(0, 3).join(", ")}.`);
    else add("network.data_only", "pass", "The published definition is declarative data only; nothing in it executes on its own.");
  }

  if (!networkOk) {
    add("network.limits", "skip", "No network definition to inspect.");
  } else {
    const netSteps = Number(network.max_steps);
    const manLimits = isPlainObject(manifest && manifest.limits) ? manifest.limits : null;
    const manCalls = manLimits ? Number(manLimits.max_agent_calls) : NaN;
    const hasSteps = Number.isFinite(netSteps) && netSteps > 0;
    const hasBudget = Number.isFinite(manCalls) && manCalls > 0;
    if (hasSteps && hasBudget) add("network.limits", "pass", `max_steps ${netSteps}; manifest budgets max_agent_calls ${manCalls}, max_seconds ${manLimits.max_seconds ?? "—"}.`);
    else if (hasSteps) add("network.limits", "warn", `Only the per-run step limit is declared (max_steps ${netSteps}); no site-level agent/remote/time budget.`);
    else add("network.limits", "fail", "No finite execution limit is declared. A caller must impose its own ceiling.");
  }

  // ---- policy -----------------------------------------------------------
  if (!manifestOk) {
    add("policy.peer", "skip", "No manifest to read a peer policy from.");
  } else {
    const p = manifest.peer_policy;
    const peers = Array.isArray(manifest.allowed_peers) ? manifest.allowed_peers : [];
    if (!isPlainObject(p)) add("policy.peer", "warn", "No peer_policy block; contact policy must default to asking the visitor for every origin.");
    else if (p.mode === "open" || peers.includes("*")) add("policy.peer", "fail", "Peer policy is open (any origin may be contacted).");
    else if (p.consent_required !== true) add("policy.peer", "warn", "Peer policy has no consent requirement; a conforming caller would still ask.");
    else add("policy.peer", "pass", `${p.mode || "declared"} policy, consent required${peers.length ? `, ${peers.length} allowed peer${peers.length > 1 ? "s" : ""}` : ""}.`);
  }

  if (!manifestOk) {
    add("policy.private", "skip", "No manifest to read private-context rules from.");
  } else {
    const pc = manifest.private_context;
    if (!isPlainObject(pc)) add("policy.private", "warn", "No private_context block. A conforming caller still applies deny-by-default, but the site does not state what may cross a boundary.");
    else if (pc.default !== "deny") add("policy.private", "fail", `private_context.default is "${pc.default}" rather than "deny".`);
    else add("policy.private", "pass", `Private context defaults to deny${isPlainObject(pc.allow) && Object.keys(pc.allow).length ? `, with ${Object.keys(pc.allow).length} named allow rule(s)` : " with no allow rules"}.`);
  }

  if (!manifestOk) {
    add("policy.model", "skip", "No manifest to inspect for inference configuration.");
  } else {
    const text = JSON.stringify(manifest);
    const leak = text.match(/\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,})\b/);
    const router = manifest.llm_router;
    if (leak) add("policy.model", "fail", `The manifest publishes a credential-like string (${leak[0].slice(0, 6)}…). Inference keys belong to the visitor.`);
    else if (!isPlainObject(router)) add("policy.model", "warn", "No llm_router metadata; the caller still chooses the router.");
    else add("policy.model", "pass", `Router metadata present (${router.mode || "mode not stated"}); no publisher key is published${router.publisher_key === false ? " and the manifest says so" : ""}.`);
  }

  if (!networkOk) {
    add("policy.injection", "skip", "No instructions to scan.");
  } else {
    const found = injectionFindings(agents);
    if (found.length) add("policy.injection", "fail", `${found.length} instruction passage${found.length > 1 ? "s" : ""} ${found.length > 1 ? "try" : "tries"} to manipulate the caller's model or collect secrets: ${truncate(found[0].phrase, 100)}`, { detail: found });
    else add("policy.injection", "pass", "No instruction passage asks a caller's model to ignore its policy, harvest credentials or deceive the visitor.");
  }

  if (!networkOk) {
    add("actions.declared", "skip", "No network definition to inspect.");
  } else {
    const used = new Set();
    for (const a of agents) for (const r of a.tools || []) if (typeof r === "string") used.add(r);
    const problems = [];
    const soft = [];
    for (const [name, decl] of declaredActions.entries()) {
      const isUsed = used.has(name);
      if (decl.undeclared) {
        if (isUsed) soft.push(`${name} is listed but its effect and destination are not published`);
        continue;
      }
      if (!isUsed) continue;
      if (!decl.effect) problems.push(`${name} has no effect`);
      if (!decl.destination) problems.push(`${name} has no destination`);
    }
    if (problems.length) add("actions.declared", "fail", problems.slice(0, 3).join("; ") + (problems.length > 3 ? "…" : ""));
    else if (soft.length) add("actions.declared", "warn", soft.slice(0, 2).join("; ") + "; the actions module may register them at runtime, which a static audit cannot read.");
    else if (declaredActions.size === 0) add("actions.declared", "pass", "No site actions declared; the network only reads and delegates.");
    else add("actions.declared", "pass", `${declaredActions.size} action${declaredActions.size > 1 ? "s" : ""} declared with purpose, effect and destination.`);
  }

  if (!manifestOk) {
    add("actions.effects", "skip", "No manifest to classify actions from.");
  } else {
    const bad = [];
    let classified = 0;
    for (const [name, decl] of declaredActions.entries()) {
      if (decl.undeclared) continue;
      classified++;
      if (!["read", "write", "irreversible"].includes(decl.effect)) bad.push(`${name}: effect "${decl.effect}"`);
      if ((decl.effect === "write" || decl.effect === "irreversible") && decl.confirmation !== "required") bad.push(`${name}: write without required confirmation`);
    }
    if (bad.length) add("actions.effects", "fail", bad.slice(0, 3).join("; "));
    else if (declaredActions.size > 0 && classified === 0) add("actions.effects", "warn", "Actions are listed without effect classifications in the manifest; a static auditor cannot see which ones write.");
    else if (declaredActions.size === 0) add("actions.effects", "pass", "No writes to confirm.");
    else add("actions.effects", "pass", "Every write is classified and requires the visitor's confirmation.");
  }

  const scheme = (() => {
    try {
      return new URL(target.base).protocol;
    } catch {
      return "";
    }
  })();
  const loopback = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(target.base);
  if (scheme === "https:") add("deploy.https", "pass", "HTTPS.");
  else if (loopback) add("deploy.https", "pass", "Loopback HTTP — permitted for local development only.");
  else add("deploy.https", "fail", "Not served over HTTPS.");

  if (manifestOk && typeof manifest.license === "string" && manifest.license.trim()) {
    add("content.license", "pass", `License stated: ${truncate(manifest.license, 60)}.`);
  } else {
    add("content.license", "warn", "No reuse terms in the manifest. Published instructions are public; their reuse terms are not stated.");
  }

  const usesSymbolic = networkOk && agents.some((a) => (a.tools || []).some((r) => typeof r === "string" && !names.includes(r) && !declaredActions.has(r) && !/^https?:\/\//i.test(r)));
  if (!usesSymbolic) add("links.map", "pass", "No symbolic peer references, so no link map is needed.");
  else if (linksStatus === 200 && links) add("links.map", "pass", `links.json published and resolves ${networkEntry ? `"${networkEntry.name}"` : "the network"}.`);
  else add("links.map", "warn", "Symbolic peer references are used but links.json is missing, so a caller cannot resolve them without an override.");

  add("integrity.digest", "pass", `SHA-256 manifest ${shortHash(digests.manifest_sha256, 16)}… · network ${shortHash(digests.network_sha256, 16)}…`);

  // ---- scoring ----------------------------------------------------------
  const scored = checks.filter((c) => c.status !== "skip");
  const total = scored.reduce((s, c) => s + c.w, 0) || 1;
  const got = scored.reduce((s, c) => s + (c.status === "pass" ? c.w : c.status === "warn" ? c.w * 0.5 : 0), 0);
  const score = Math.round((got / total) * 100);
  const fatalFail = checks.some((c) => c.fatal && c.status === "fail");
  const grade = fatalFail ? "F" : score >= 90 ? "A" : score >= 78 ? "B" : score >= 62 ? "C" : "D";

  const verdicts = {
    A: "Consistent with the published profile and readable by a conforming caller. This is a statement about published artifacts, not a security audit: the files can change, so compare the digests before you rely on them.",
    B: "Broadly conforming with gaps a careful caller should know about. Read the amber checks before you delegate.",
    C: "Material gaps. It may still run, but the visitor carries most of the risk.",
    D: "Not enough of the profile is implemented to treat this as a trustworthy agent site.",
    F: "Rejected. The site does not publish a valid, loadable agent network, so a conforming caller must stop before any model call.",
  };

  const riskFlags = [];
  for (const c of checks) {
    if (c.status === "fail") riskFlags.push({ level: c.fatal ? "critical" : "high", text: c.evidence, check: c.id });
    else if (c.status === "warn") riskFlags.push({ level: "medium", text: c.evidence, check: c.id });
  }

  const policy = {
    consent_required: !!(manifest && manifest.peer_policy && manifest.peer_policy.consent_required === true),
    peer_mode: manifest && manifest.peer_policy ? manifest.peer_policy.mode || "unstated" : "unstated",
    allowed_peers: manifest && Array.isArray(manifest.allowed_peers) ? manifest.allowed_peers : [],
    private_default: manifest && manifest.private_context ? manifest.private_context.default || "unstated" : "unstated",
    private_allow: manifest && manifest.private_context && isPlainObject(manifest.private_context.allow) ? manifest.private_context.allow : {},
    limits: {
      max_steps: Number(network && network.max_steps) || null,
      ...(manifest && isPlainObject(manifest.limits) ? manifest.limits : {}),
    },
    router: manifest && isPlainObject(manifest.llm_router) ? { mode: manifest.llm_router.mode || "unstated", base_url: manifest.llm_router.base_url || null, publisher_key: manifest.llm_router.publisher_key !== undefined ? manifest.llm_router.publisher_key : null } : null,
    actions: [...declaredActions.values()].filter((d) => !d.undeclared).map((d) => ({ name: d.name, effect: d.effect, destination: d.destination, confirmation: d.confirmation || null })),
    peer_refs: (() => {
      const out = [];
      for (const a of agents) for (const r of a.tools || []) {
        if (typeof r === "string" && /^https?:\/\//i.test(r)) out.push(r);
      }
      return out;
    })(),
  };

  return {
    checks,
    score,
    grade,
    verdict: verdicts[grade],
    fatal: fatalFail,
    risks: riskFlags,
    policy,
    counts: {
      pass: checks.filter((c) => c.status === "pass").length,
      warn: checks.filter((c) => c.status === "warn").length,
      fail: checks.filter((c) => c.status === "fail").length,
      skip: checks.filter((c) => c.status === "skip").length,
    },
    digests,
    target: {
      input: target.input || null,
      base: target.base,
      manifest_url: manifestUrl || null,
      network_url: networkUrl || null,
      network: networkEntry ? networkEntry.name : null,
      front_man: networkEntry ? networkEntry.front_man : null,
      host: (() => {
        try {
          return new URL(target.base).host;
        } catch {
          return null;
        }
      })(),
    },
    manifest_meta: manifest && manifest.brand ? { brand: manifest.brand, site_name: manifest.site_name || null, description: manifest.description || null, networks: Array.isArray(manifest.networks) ? manifest.networks.map((n) => ({ name: n.name, description: n.description || "" })) : [] } : null,
    network_meta: network && isPlainObject(network.metadata) ? { description: network.metadata.description || "", version: network.metadata.version || null } : null,
    same_origin: !!sameOrigin,
    generated_at: new Date().toISOString(),
  };
}

export function resolvePeerRef(ref, networkName, links) {
  if (/^https?:\/\//i.test(ref)) return ref;
  if (links && links.networks && links.networks[networkName] && typeof links.networks[networkName][ref] === "string") return links.networks[networkName][ref];
  return null;
}

export function normalizeNetworkUrl(base, ref) {
  return resolveUrl(base, ref);
}

export { isPlainObject, agentList };
