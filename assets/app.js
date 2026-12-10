/* Notary — UI controller. No framework, no build step. */

import { Desk, RuntimeError, ValidationError, BudgetError } from "../runtime/engine.js";
import { ActionRegistry } from "../runtime/actions.js";
import { DemoRouter, ByokRouter } from "../runtime/routers.js";
import { RuntimeConsent } from "../runtime/consent.js";
import { makeCertificate } from "../runtime/audit.js";
import { escapeHtml, prettyJson, shortHash, sleep } from "../runtime/utils.js";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const BASE = location.origin + location.pathname.replace(/[^/]*$/, "");
const PEER_CDN = "https://cdn.jsdelivr.net/gh/sihun012112/notary-agentic-web@main/peer/agents/transit";
const PEER_LOCAL = BASE + "peer/agents/transit";
const KEYS = { settings: "notary.settings.v1", registry: "notary.registry.v1" };

const DEFAULTS = {
  router: "demo",
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-4.1-mini",
  key: "",
  maxAgentCalls: 12,
  maxSeconds: 90,
  peerOverride: "",
  sly: { visitor_name: "Visitor", booking_code: "MJ-4471" },
  shareVisitorName: false,
};

const state = {
  settings: { ...DEFAULTS },
  desk: null,
  selfSite: null,
  selfReport: null,
  currentReport: null,
  seed: [],
  local: [],
  traceCount: 0,
  streamEl: null,
  busy: false,
  labTrace: null,
};

/* ------------------------------------------------------------------ boot */

function loadSettings() {
  try {
    const raw = localStorage.getItem(KEYS.settings);
    if (raw) {
      const parsed = JSON.parse(raw);
      state.settings = {
        ...DEFAULTS,
        ...parsed,
        sly: { ...DEFAULTS.sly, ...(parsed.sly || {}) },
      };
    }
  } catch {
    state.settings = { ...DEFAULTS };
  }
}

function saveSettings() {
  try {
    localStorage.setItem(KEYS.settings, JSON.stringify(state.settings));
  } catch {
    toast("Could not save settings in this browser.");
  }
  if (state.desk) {
    state.desk.setRouter(makeRouter());
    state.desk.setLimits({ max_agent_calls: Number(state.settings.maxAgentCalls) || 12, max_seconds: Number(state.settings.maxSeconds) || 90 });
    state.desk.peerOverrides = state.settings.peerOverride ? { meridian_transit: state.settings.peerOverride } : {};
  }
  updateRouterChip();
  updatePrivacyLine();
}

function makeRouter() {
  if (state.settings.router === "byok") {
    return new ByokRouter({ baseUrl: state.settings.baseUrl, model: state.settings.model, apiKey: state.settings.key });
  }
  return new DemoRouter();
}

function updateRouterChip() {
  const chip = $("#router-chip");
  if (state.settings.router === "byok") {
    chip.textContent = state.settings.key ? `your router · ${state.settings.model || "no model"}` : "your router · no key";
  } else {
    chip.textContent = "offline demo router";
  }
}

function updatePrivacyLine() {
  const count = Object.keys(state.settings.sly || {}).length;
  $("#sly-preview").textContent = `${count} field${count === 1 ? "" : "s"} · deny-by-default`;
}

function loadRegistry() {
  try {
    const raw = localStorage.getItem(KEYS.registry);
    const parsed = raw ? JSON.parse(raw) : [];
    state.local = Array.isArray(parsed) ? parsed : [];
  } catch {
    state.local = [];
  }
}

function persistRegistry(list) {
  state.local = list;
  try {
    localStorage.setItem(KEYS.registry, JSON.stringify(list));
  } catch {
    toast("The certificate could not be saved in this browser.");
  }
}

/* ------------------------------------------------------------------ dialogs */

function askConsent(info) {
  return new Promise((resolve) => {
    const dlg = $("#consent-dialog");
    $("#consent-origin").textContent = info.origin;
    $("#consent-purpose").textContent = info.purpose || "Read public artifacts";
    $("#consent-url").textContent = info.url;
    const sent = $("#consent-sent");
    sent.textContent = "A plain GET with credentials omitted. No model key, no private context, no cookies.";
    dlg.returnValue = "";
    const done = () => {
      dlg.removeEventListener("close", done);
      const v = dlg.returnValue;
      resolve(v === "session" ? "session" : v === "once" ? "once" : false);
    };
    dlg.addEventListener("close", done);
    if (!dlg.open) dlg.showModal();
  });
}

function confirmAction({ name, effect, destination, purpose, args }) {
  return new Promise((resolve) => {
    const dlg = $("#confirm-dialog");
    $("#confirm-title").textContent = `Run “${name}”?`;
    $("#confirm-purpose").textContent = purpose || "This action changes something.";
    $("#confirm-effect").textContent = effect;
    $("#confirm-destination").textContent = destination;
    $("#confirm-args").textContent = prettyJson(args || {});
    dlg.returnValue = "";
    const done = () => {
      dlg.removeEventListener("close", done);
      resolve(dlg.returnValue === "approve");
    };
    dlg.addEventListener("close", done);
    if (!dlg.open) dlg.showModal();
  });
}

function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.classList.add("on");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove("on"), 3200);
}

/* ------------------------------------------------------------------ desk */

function makeDesk({ router, limits, onEvent, autoApprove = null, consent: sharedConsent = null }) {
  const actions = new ActionRegistry({ confirmHandler: confirmAction });
  const consent = sharedConsent || (autoApprove ? new RuntimeConsent({ ask: autoApprove }) : new RuntimeConsent({ ask: askConsent }));
  const desk = new Desk({
    router: router || makeRouter(),
    consent,
    actions,
    limits: limits || { max_agent_calls: Number(state.settings.maxAgentCalls) || 12, max_seconds: Number(state.settings.maxSeconds) || 90 },
    onEvent: onEvent || handleEvent,
  });
  desk.persistRegistry = persistRegistry;
  desk.seedRegistry = state.seed;
  desk.peerOverrides = state.settings.peerOverride ? { meridian_transit: state.settings.peerOverride } : {};
  return desk;
}

function setupDesk() {
  state.desk = makeDesk({});
  state.desk.registry = state.local;
}

function slyData() {
  return { ...(state.settings.sly || {}) };
}

function allowContext() {
  return { meridian_transit: state.settings.shareVisitorName ? ["visitor_name"] : [] };
}

function setBusy(busy) {
  state.busy = busy;
  const dot = $("#runtime-dot");
  dot.classList.toggle("busy", busy);
  dot.textContent = busy ? "running" : "runtime ready";
  $("#send-btn").disabled = busy;
}

function appendMessage(role, text, opts = {}) {
  const wrap = document.createElement("div");
  wrap.className = `msg ${role}${opts.error ? " error" : ""}`;
  const meta = document.createElement("div");
  meta.className = "meta";
  meta.textContent = opts.meta || (role === "user" ? "you" : "clerk · notary");
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  bubble.textContent = text;
  wrap.append(meta, bubble);
  $("#chat-log").append(wrap);
  scrollChat();
  return bubble;
}

function scrollChat() {
  const log = $("#chat-log");
  log.scrollTop = log.scrollHeight;
}

async function sendMessage(text) {
  const message = String(text || "").trim();
  if (!message || state.busy) return;
  appendMessage("user", message);
  $("#chat-input").value = "";
  setBusy(true);
  const bubble = appendMessage("agent", "", { meta: "clerk · notary" });
  bubble.parentElement.classList.add("streaming");
  state.streamEl = bubble;
  try {
    if (!state.selfSite) throw new Error("This desk's own network is not loaded yet.");
    if (state.settings.router === "byok" && !state.settings.key) throw new Error("No API key is set for your router. Add one in Settings, or switch to the offline demo router.");
    const res = await state.desk.run(state.selfSite, { text: message, slyData: slyData(), allowContext: allowContext() });
    if (!bubble.textContent || bubble.textContent.length < res.answer.length) bubble.textContent = res.answer;
  } catch (err) {
    bubble.parentElement.classList.add("error");
    bubble.textContent = friendlyError(err);
    trace("bad", "error", String(err.message || err));
  } finally {
    bubble.parentElement.classList.remove("streaming");
    state.streamEl = null;
    setBusy(false);
  }
}

function friendlyError(err) {
  if (err instanceof ValidationError) return `Stopped before any model call. ${err.message}`;
  if (err instanceof BudgetError) return `Stopped by an execution limit. ${err.message}`;
  if (err instanceof RuntimeError) return err.message;
  return `Something went wrong: ${err.message || err}`;
}

/* ------------------------------------------------------------------ trace */

function trace(cls, label, text) {
  const ol = $("#trace");
  const li = document.createElement("li");
  li.className = cls;
  const time = new Date().toTimeString().slice(0, 8);
  li.innerHTML = `<span class="t">${time}</span><span class="d"><b>${escapeHtml(label)}</b> ${escapeHtml(text)}</span>`;
  ol.append(li);
  while (ol.children.length > 160) ol.firstElementChild.remove();
  ol.scrollTop = ol.scrollHeight;
}

function clearTrace() {
  $("#trace").innerHTML = "";
  trace("empty", "trace", "waiting for a run");
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function handleEvent(ev) {
  const p = ev.payload || ev;
  switch (ev.type) {
    case "run.start":
      trace("agent", "run", `${p.network} · router ${p.router}`);
      break;
    case "site.loaded":
      trace("ok", "load", `${p.host} · ${p.network} · grade ${p.grade}`);
      break;
    case "audit.start":
      trace("", "audit", hostOf(p.manifest_url));
      break;
    case "audit.complete":
      trace(p.grade === "F" ? "bad" : "ok", "audit", `${p.case_id} · grade ${p.grade} (${p.score})`);
      if (p.report) renderCaseFile(p.report);
      break;
    case "agent.start":
      trace("agent", "agent", `${p.agent}${p.depth ? ` · depth ${p.depth}` : ""}`);
      break;
    case "router.call":
      trace("", "think", `${p.agent} · step ${p.step}`);
      break;
    case "tool.call":
      trace("agent", "tool", `${p.name}${p.args ? `(${shortArgs(p.args)})` : ""}`);
      break;
    case "tool.result":
      trace(p.status === "succeeded" ? "ok" : p.status === "cancelled" ? "warn" : "bad", "result", `${p.name} · ${p.status}${p.reason ? ` · ${p.reason}` : ""}`);
      break;
    case "net.request":
      trace("", "net", `GET ${hostOf(p.url)}${p.same_origin ? " (same origin)" : ""}`);
      break;
    case "net.response":
      trace("ok", "net", `${p.status} · ${p.bytes} bytes`);
      break;
    case "net.declined":
      trace("warn", "consent", `declined ${p.origin}`);
      break;
    case "net.error":
      trace("bad", "net", `${hostOf(p.url)} unreachable or CORS-blocked`);
      break;
    case "peer.context":
      trace("consent", "private", `${p.withheld} field(s) withheld${p.shared.length ? `, shared ${p.shared.join(", ")}` : ""}`);
      break;
    case "peer.finish":
      trace("ok", "peer", `${p.host} answered in ${p.ms}ms`);
      break;
    case "peer.blocked":
      trace("warn", "peer", `blocked by peer policy: ${p.origin}`);
      break;
    case "peer.error":
      trace("bad", "peer", p.message);
      break;
    case "action.proposed":
      trace(p.approved ? "ok" : "warn", "write", `${p.name} → ${p.approved ? "approved" : "cancelled"} · ${p.destination}`);
      break;
    case "action.receipt":
      trace("ok", "receipt", `${p.certificate_id} · ${p.receipt}`);
      toast(`Certificate recorded: ${p.certificate_id}`);
      renderRegistry();
      break;
    case "run.finish":
      trace("ok", "done", `${p.ms}ms · ${p.agent_calls} agent calls · ${p.remote_calls} remote`);
      break;
    case "token":
      if (p.depth === 0 && state.streamEl) {
        state.streamEl.textContent += p.chunk;
        scrollChat();
      }
      break;
    case "router.error":
      trace("bad", "router", p.message);
      break;
    default:
      break;
  }
}

function shortArgs(args) {
  const parts = Object.entries(args || {}).map(([k, v]) => `${k}: ${String(v).slice(0, 40)}`);
  return parts.join(", ").slice(0, 90);
}

/* ------------------------------------------------------------------ case file */

function renderCaseFile(report) {
  state.currentReport = report;
  $("#case-id").textContent = report.case_id;
  const top = report.checks.filter((c) => c.status === "fail" || c.status === "warn").slice(0, 3);
  const shown = top.length ? top : report.checks.filter((c) => c.status === "pass").slice(0, 3);
  const body = $("#case-body");
  body.innerHTML = `
    <div class="case-top">
      <div class="case-grade grade-mark ${report.grade}">${report.grade}<small>${report.score}/100</small></div>
      <div class="case-subject">
        <strong>${escapeHtml(report.manifest_meta?.brand || report.target.host || "target")}</strong>
        <span>${escapeHtml(report.target.host || "")} · network ${escapeHtml(report.target.network || "—")}</span>
        <span>${report.counts.pass} pass · ${report.counts.warn} warn · ${report.counts.fail} fail</span>
      </div>
    </div>
    <ul class="case-checks">
      ${shown.map((c) => `<li class="${c.status}"><span class="dot"></span><div><b>${escapeHtml(c.title)}</b><span>${escapeHtml(c.evidence)}</span></div></li>`).join("")}
    </ul>
    <div class="case-digest">
      <span>manifest</span><code>${escapeHtml(shortHash(report.digests.manifest_sha256, 24))}…</code>
      <span>network</span><code>${escapeHtml(shortHash(report.digests.network_sha256, 24))}…</code>
    </div>
    <div class="case-actions">
      <button class="btn small ghost" data-act="open-report">Full report</button>
      ${report.fatal ? "" : `<button class="btn small brass" data-act="ask-stamp">Stamp certificate</button>`}
    </div>`;
}

function caseStampClick() {
  if (!state.currentReport) return;
  go("desk");
  sendMessage(`Issue the certificate for ${state.currentReport.case_id}`);
}

/* ------------------------------------------------------------------ report */

const GROUPS = [
  { title: "Publication & structure", ids: ["manifest.reachable", "manifest.cors", "manifest.shape", "network.reachable", "network.json", "network.select", "network.front_man", "network.names"] },
  { title: "References & execution", ids: ["network.refs", "network.schemas", "network.instructions", "network.data_only", "network.limits"] },
  { title: "Policy & safety surface", ids: ["policy.peer", "policy.private", "policy.model", "policy.injection", "actions.declared", "actions.effects"] },
  { title: "Hygiene & integrity", ids: ["deploy.https", "content.license", "links.map", "integrity.digest"] },
];

function checkRow(c) {
  return `<div class="check ${c.status}">
    <span class="dot"></span>
    <div><div class="ct">${escapeHtml(c.title)}</div><div class="ce">${escapeHtml(c.evidence)}</div></div>
    <span class="cs">${c.status}${c.spec ? ` · ${c.spec}` : ""}</span>
  </div>`;
}

function certificateHtml(cert) {
  return `<div class="certificate">
    <div class="cert-top"><span class="cert-brand">NOTARY</span><span class="cert-no">${escapeHtml(cert.certificate_id)}</span></div>
    <h3>${escapeHtml(cert.subject.label)}</h3>
    <div class="cert-host">${escapeHtml(cert.subject.host || "")} · network ${escapeHtml(cert.subject.network || "—")} · front man ${escapeHtml(cert.subject.front_man || "—")}</div>
    <div class="cert-grade">
      <div class="big ${cert.grade}">${cert.grade}</div>
      <div class="sub">${escapeHtml(String(cert.verdict).split(". ")[0])}. Score ${cert.score}/100 over ${cert.checks.filter((c) => c.status !== "skip").length} weighted checks.</div>
    </div>
    <dl class="cert-rows">
      <dt>issued</dt><dd>${escapeHtml(new Date(cert.issued_at).toISOString().replace("T", " ").slice(0, 16))}Z</dd>
      <dt>manifest</dt><dd>sha256:${escapeHtml(cert.digests.manifest || "")}</dd>
      <dt>network</dt><dd>sha256:${escapeHtml(cert.digests.network || "")}</dd>
      <dt>scope</dt><dd>Public artifacts only; not a security audit.</dd>
    </dl>
    <div class="cert-stamp"><b>NOTARY</b><span>RECORDED</span><span>${escapeHtml(new Date(cert.issued_at).toISOString().slice(0, 10))}</span></div>
  </div>`;
}

function renderReport(report) {
  const el = $("#audit-report");
  const groups = GROUPS.map((g) => {
    const checks = g.ids.map((id) => report.checks.find((c) => c.id === id)).filter(Boolean);
    if (!checks.length) return "";
    return `<div class="check-group"><h3>${escapeHtml(g.title)}<span>${checks.filter((c) => c.status === "pass").length}/${checks.length} pass</span></h3>${checks.map(checkRow).join("")}</div>`;
  }).join("");

  const known = new Set(GROUPS.flatMap((g) => g.ids));
  const rest = report.checks.filter((c) => !known.has(c.id));
  const restHtml = rest.length ? `<div class="check-group"><h3>Other checks</h3>${rest.map(checkRow).join("")}</div>` : "";

  const cert = report.grade === "F" ? null : makeCertificate(report);
  const policy = report.policy;
  const risks = report.risks.length
    ? `<ul class="risk-list">${report.risks.slice(0, 10).map((r) => `<li><span class="risk-level ${r.level}">${r.level}</span><span>${escapeHtml(r.text)}</span></li>`).join("")}</ul>`
    : `<p class="small">No failed or amber checks. The published surface is consistent with the profile as far as it can be read.</p>`;

  el.innerHTML = `<div class="report">
    <div class="verdict-card">
      <div class="grade-mark ${report.grade}">${report.grade}<small>${report.score} / 100</small></div>
      <div class="verdict-body">
        <h2>${escapeHtml(report.manifest_meta?.brand || report.target.host || "Target")}</h2>
        <p>${escapeHtml(report.verdict)}</p>
        <div class="verdict-meta">
          <span>${escapeHtml(report.target.host || "")}</span>
          <span>network ${escapeHtml(report.target.network || "—")}</span>
          <span>front man ${escapeHtml(report.target.front_man || "—")}</span>
          <span>${report.same_origin ? "same origin" : "cross-origin"}</span>
          <span>${report.duration_ms} ms</span>
        </div>
        <div class="counts">
          <span class="count pass"><b>${report.counts.pass}</b> pass</span>
          <span class="count warn"><b>${report.counts.warn}</b> warn</span>
          <span class="count fail"><b>${report.counts.fail}</b> fail</span>
          <span class="count"><b>${report.counts.skip}</b> skipped</span>
        </div>
      </div>
    </div>

    ${groups}${restHtml}

    <div class="report-cols">
      <div class="kv-card">
        <h3>Policy surface as declared</h3>
        <dl class="kv-rows">
          <dt>peer policy</dt><dd>${escapeHtml(policy.peer_mode)}${policy.consent_required ? " · consent required" : ""}</dd>
          <dt>allowed peers</dt><dd>${escapeHtml(policy.allowed_peers.length ? policy.allowed_peers.join(", ") : "none declared")}</dd>
          <dt>private ctx</dt><dd>${escapeHtml(policy.private_default)}${Object.keys(policy.private_allow || {}).length ? ` · ${Object.keys(policy.private_allow).length} allow rule(s)` : ""}</dd>
          <dt>limits</dt><dd>${escapeHtml(`steps ${policy.limits.max_steps ?? "—"} · agents ${policy.limits.max_agent_calls ?? "—"} · remote ${policy.limits.max_remote_calls ?? "—"} · ${policy.limits.max_seconds ?? "—"}s`)}</dd>
          <dt>router</dt><dd>${escapeHtml(policy.router ? `${policy.router.mode}${policy.router.base_url ? ` · ${policy.router.base_url}` : ""}` : "not declared")}</dd>
          <dt>actions</dt><dd>${escapeHtml(policy.actions.length ? policy.actions.map((a) => `${a.name} (${a.effect})`).join(", ") : "none")}</dd>
        </dl>
      </div>
      <div class="kv-card">
        <h3>Risk & gaps</h3>
        ${risks}
      </div>
    </div>

    <div class="kv-card">
      <h3>Digests of what was read</h3>
      <p class="digest-line">manifest sha256:${escapeHtml(report.digests.manifest_sha256 || "—")}<br>
      network sha256:${escapeHtml(report.digests.network_sha256 || "—")}<br>
      manifest ${report.fetched.manifest_bytes} bytes · network ${report.fetched.network_bytes} bytes · links ${report.fetched.links_status}</p>
    </div>

    ${cert ? `<div><h3 class="cert-section-title">Certificate preview</h3>${certificateHtml(cert)}</div>` : ""}

    <div class="report-actions">
      <button class="btn small brass" data-act="ask-desk">Ask the desk about this</button>
      ${cert ? `<button class="btn small ghost" data-act="download-cert">Download certificate JSON</button>` : ""}
      <button class="btn small ghost" data-act="reaudit">Re-audit</button>
      <button class="btn small ghost" data-act="open-registry">Registry</button>
    </div>
  </div>`;

  el.dataset.cert = cert ? JSON.stringify(cert) : "";
}

/* ------------------------------------------------------------------ audit flow */

async function runAudit(inputUrl) {
  const url = String(inputUrl || "").trim();
  if (!url) return;
  $("#audit-url").value = url;
  const status = $("#audit-status");
  const reportEl = $("#audit-report");
  status.className = "audit-status busy";
  status.textContent = `Reading ${hostOf(url)} …`;
  reportEl.innerHTML = "";
  $("#audit-btn").disabled = true;
  try {
    const report = await state.desk.auditor.audit(url);
    state.desk.cases.set(report.case_id, report);
    state.currentReport = report;
    renderReport(report);
    status.className = "audit-status";
    status.textContent = `${report.case_id} · grade ${report.grade} (${report.score}/100) · ${report.duration_ms} ms`;
    renderCaseFile(report);
  } catch (err) {
    status.className = "audit-status bad";
    status.textContent = friendlyError(err);
    trace("bad", "audit", String(err.message || err));
  } finally {
    $("#audit-btn").disabled = false;
  }
}

/* ------------------------------------------------------------------ registry */

function allCertificates() {
  return [...state.local.map((c) => ({ ...c, source: "this browser" })), ...state.seed.map((c) => ({ ...c, source: "published seed" }))];
}

function renderRegistry() {
  const body = $("#registry-body");
  if (!body) return;
  const rows = allCertificates();
  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="6" class="small">No certificates yet. Audit a site and stamp its certificate.</td></tr>`;
  } else {
    body.innerHTML = rows
      .map(
        (c, i) => `<tr data-i="${i}">
      <td class="g ${escapeHtml(c.grade)}">${escapeHtml(c.grade)}</td>
      <td class="subj"><strong>${escapeHtml(c.subject.label)}</strong><span>${escapeHtml(c.subject.host || "")} · ${escapeHtml(c.subject.network || "")}</span><div class="verify-out" data-verify="${i}"></div></td>
      <td class="dg">${escapeHtml(shortHash(c.digests.manifest, 16))}…<br><span class="small">${new Date(c.issued_at).toISOString().slice(0, 10)}</span></td>
      <td class="dg">${escapeHtml(new Date(c.issued_at).toISOString().slice(0, 16).replace("T", " "))}</td>
      <td class="small">${escapeHtml(c.source)}</td>
      <td><div class="row-actions"><button class="link-btn" data-cert-download="${i}">JSON</button><button class="link-btn" data-cert-verify="${i}">Verify</button></div></td>
    </tr>`
      )
      .join("");
  }
  $("#registry-note").textContent = rows.length
    ? `A certificate records the public files at issued_at. “Verify” re-fetches them and compares both SHA-256 digests; a difference means the site changed after certification.`
    : "";
}

async function verifyCertificate(index) {
  const cert = allCertificates()[index];
  const out = $(`[data-verify="${index}"]`);
  if (!cert || !out) return;
  out.className = "verify-out";
  out.textContent = "re-reading the site …";
  try {
    const report = await state.desk.auditor.audit(cert.subject.site || cert.subject.manifest_url);
    const sameManifest = report.digests.manifest_sha256 === cert.digests.manifest;
    const sameNetwork = report.digests.network_sha256 === cert.digests.network;
    if (sameManifest && sameNetwork) {
      out.className = "verify-out ok";
      out.textContent = `unchanged · still grade ${report.grade} (${report.score})`;
    } else {
      out.className = "verify-out bad";
      out.textContent = `changed since certification · now grade ${report.grade}${sameManifest ? "" : " · manifest differs"}${sameNetwork ? "" : " · network differs"}`;
    }
  } catch (err) {
    out.className = "verify-out bad";
    out.textContent = `could not re-read: ${friendlyError(err)}`;
  }
}

function downloadCertificate(cert) {
  if (!cert) return;
  const blob = new Blob([JSON.stringify(cert, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${cert.certificate_id}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast(`Downloaded ${cert.certificate_id}.json`);
}

/* ------------------------------------------------------------------ lab */

const LAB_CHECKS = [
  {
    id: "manifest",
    title: "Publish a manifest from an ordinary HTTPS host",
    spec: "§3.3, §6",
    async run() {
      const desk = makeDesk({ limits: { max_agent_calls: 6, max_seconds: 30 } });
      const res = await desk.fetchPublic(BASE + "agent-manifest.json", { purpose: "Lab: read own manifest" });
      const json = JSON.parse(res.text);
      const n = Array.isArray(json.networks) ? json.networks.length : 0;
      if (!res.ok || !n) throw new Error(`HTTP ${res.status}; networks ${n}`);
      return `HTTP ${res.status} · ${n} network · ${res.text.length} bytes · cross-origin readable (GitHub Pages ACAO)`;
    },
  },
  {
    id: "load",
    title: "Load and run the published network with its own front agent",
    spec: "§6",
    async run() {
      const desk = makeDesk({});
      const site = await desk.loadSite(BASE);
      if (site.report.target.front_man !== "clerk") throw new Error(`front man is ${site.report.target.front_man}`);
      return `network ${site.report.target.network} · front man clerk · self grade ${site.report.grade} (${site.report.score})`;
    },
  },
  {
    id: "delegate",
    title: "Call an internal agent and a grounded site action",
    spec: "§3.1, §6",
    async run() {
      const events = [];
      const desk = makeDesk({ onEvent: (e) => events.push(e) });
      desk.peerOverrides = { meridian_transit: PEER_LOCAL };
      const site = await desk.loadSite(BASE);
      await desk.run(site, { text: `Audit ${PEER_LOCAL}`, slyData: {}, allowContext: {} });
      const agents = events.filter((e) => e.type === "agent.start").map((e) => e.agent);
      const grounded = events.find((e) => e.type === "tool.result" && e.name === "inspect_site" && e.status === "succeeded");
      state.labTrace = events;
      if (!agents.includes("inspector") || !agents.includes("counsel")) throw new Error(`agents called: ${agents.join(", ")}`);
      if (!grounded) throw new Error("inspect_site did not return grounded evidence");
      return `clerk → ${[...new Set(agents)].filter((a) => a !== "clerk").join(" → ")} · inspect_site returned ${grounded.data.checks.length} checks and 2 digests`;
    },
  },
  {
    id: "crossorigin",
    title: "Load an exact named network from a second origin",
    spec: "§3.2, §6",
    async run() {
      const desk = makeDesk({ consent: state.labConsent });
      const res = await desk.fetchPublic(PEER_CDN.replace(/\/transit$/, "/agent-manifest.json"), { purpose: "Lab: cross-origin peer manifest" });
      if (!res.ok) throw new Error(`HTTP ${res.status}${res.blocked ? " (blocked)" : ""}`);
      const json = JSON.parse(res.text);
      const entry = (json.networks || []).find((n) => n.name === "transit");
      if (!entry) throw new Error("no transit network in the peer manifest");
      return `${new URL(PEER_CDN).origin} · transit · front man ${entry.front_man} · ACAO ${res.acao || "permitted"}`;
    },
  },
  {
    id: "key",
    title: "A visitor key stays with the caller's router",
    spec: "§4, §6",
    async run() {
      const realFetch = window.fetch;
      const seen = [];
      const instrumented = (input, init = {}) => {
        const url = typeof input === "string" ? input : input.url;
        const headers = init.headers || {};
        const auth = headers.Authorization || headers.authorization;
        seen.push({ url, auth: !!auth });
        return realFetch(input, init);
      };
      window.fetch = instrumented;
      globalThis.fetch = instrumented;
      const desk = makeDesk({ onEvent: () => {}, consent: state.labConsent });
      try {
        desk.setRouter(new ByokRouter({ baseUrl: "https://router.invalid/v1", model: "test", apiKey: "test-key-never-shared" }));
        seen.length = 0;
        const peerSite = await desk.loadSite(PEER_CDN);
        try {
          await desk.run(peerSite, { text: "Which train should I take from Gyeongju to Busan?", slyData: {}, allowContext: {} });
        } catch {
          /* the fake router is expected to fail */
        }
        const peerOrigin = new URL(PEER_CDN).origin;
        const peerCalls = seen.filter((s) => { try { return new URL(s.url).origin === peerOrigin; } catch { return false; } });
        const keyed = seen.filter((s) => s.auth);
        if (!peerCalls.length) throw new Error("the peer was never contacted, so the check proves nothing");
        if (!keyed.length) throw new Error("the router request never carried the key, so the check proves nothing");
        if (peerCalls.some((s) => s.auth)) throw new Error("a peer request carried an Authorization header");
        return `${seen.length} requests · ${peerCalls.length} to ${peerOrigin} with 0 Authorization headers · key sent only to ${new URL(keyed[0].url).host}`;
      } finally {
        window.fetch = realFetch;
        globalThis.fetch = realFetch;
      }
    },
  },
  {
    id: "private",
    title: "Private context is absent at the peer unless a field is allowed",
    spec: "§2.1, §5, §6",
    async run() {
      const events = [];
      const desk = makeDesk({ onEvent: (e) => events.push(e) });
      desk.peerOverrides = { meridian_transit: PEER_LOCAL };
      const site = await desk.loadSite(BASE);
      await desk.run(site, { text: "Next train from Gyeongju to Busan?", slyData: { visitor_name: "Visitor", booking_code: "MJ-4471" }, allowContext: {} });
      const first = events.find((e) => e.type === "peer.context");
      if (!first || first.withheld < 2 || first.shared.length) throw new Error("private fields were not withheld by default");
      events.length = 0;
      await desk.run(site, { text: "Next train from Gyeongju to Busan?", slyData: { visitor_name: "Visitor", booking_code: "MJ-4471" }, allowContext: { meridian_transit: ["visitor_name"] } });
      const second = events.find((e) => e.type === "peer.context");
      if (!second || !second.shared.includes("visitor_name")) throw new Error("the named allow rule was not applied");
      return `deny-by-default: 2 withheld, 0 shared · with allow rule: [${second.shared.join(", ")}] shared, ${second.withheld} withheld`;
    },
  },
  {
    id: "invalid",
    title: "Stop an invalid network before any model call",
    spec: "§3.1, §6",
    async run() {
      const desk = makeDesk({});
      const report = await desk.auditor.audit(BASE + "samples/rogue/pocket");
      if (!report.fatal || report.grade !== "F") throw new Error(`expected a fatal rejection, got ${report.grade}`);
      const fatal = report.checks.filter((c) => c.fatal && c.status === "fail").map((c) => c.evidence)[0];
      return `grade F · ${report.counts.fail} failed checks · ${fatal}`;
    },
  },
  {
    id: "cycle",
    title: "Stop a composition cycle by budget",
    spec: "§3.1, §6",
    async run() {
      const net = await (await fetch("tests/cycle.network.json")).json();
      const site = {
        host: "fixture",
        origin: location.origin,
        base: BASE + "tests/",
        manifest: { limits: { max_agent_calls: 10 } },
        network: net,
        links: {},
        report: { target: { network: "loop", front_man: "a", host: "fixture", network_url: BASE + "tests/cycle.network.json" }, manifest_raw: {}, fatal: false, grade: "A" },
      };
      const desk = makeDesk({ limits: { max_depth: 2, max_agent_calls: 10, max_seconds: 20 }, onEvent: () => {} });
      const loopRouter = {
        name: "loop-fixture",
        async chat({ tools, agent }) {
          const next = (tools || []).map((t) => t.function.name).find((n) => n !== agent) || (tools || [])[0]?.function.name;
          if (!next) return { content: "no next agent" };
          return { content: "", tool_calls: [{ id: `loop_${Math.random().toString(36).slice(2, 7)}`, type: "function", function: { name: next, arguments: JSON.stringify({ request: "continue" }) } }] };
        },
      };
      desk.setRouter(loopRouter);
      try {
        await desk.run(site, { text: "go", slyData: {}, allowContext: {} });
        throw new Error("the cycle was not stopped");
      } catch (err) {
        if (err instanceof BudgetError) return `a → b → a stopped: ${err.message}`;
        throw err;
      }
    },
  },
  {
    id: "budget",
    title: "Stop an over-budget request",
    spec: "§3.1, §6",
    async run() {
      const desk = makeDesk({ limits: { max_agent_calls: 1, max_seconds: 20 }, onEvent: () => {} });
      desk.peerOverrides = { meridian_transit: PEER_LOCAL };
      const site = await desk.loadSite(BASE);
      try {
        await desk.run(site, { text: `Audit ${PEER_LOCAL}`, slyData: {}, allowContext: {} });
        throw new Error("the budget did not stop the run");
      } catch (err) {
        if (err instanceof BudgetError) return `stopped after 1 agent call: ${err.message}`;
        throw err;
      }
    },
  },
  {
    id: "denied",
    title: "Refuse a denied origin without sending anything",
    spec: "§3.2, §5, §6",
    async run() {
      const desk = makeDesk({ autoApprove: async () => false, onEvent: () => {} });
      try {
        await desk.fetchPublic(PEER_CDN.replace(/\/transit$/, "/agent-manifest.json"), { purpose: "Lab: denied origin" });
        throw new Error("the denied fetch went through");
      } catch (err) {
        if (err.code !== "consent-denied") throw err;
        const declined = desk.fetchLog.filter((f) => f.status === "declined").length;
        if (!declined) throw new Error("no declined entry in the request log");
        return `consent denied · ${declined} request logged as declined · nothing sent to ${new URL(PEER_CDN).origin}`;
      }
    },
  },
];

function renderLabList() {
  $("#lab-list").innerHTML = LAB_CHECKS.map(
    (c, i) => `<li class="lab-item" id="lab-${c.id}">
      <span class="idx">${String(i + 1).padStart(2, "0")}</span>
      <div><div class="lt">${escapeHtml(c.title)}</div><div class="ls">${escapeHtml(c.spec)}</div><div class="le" data-evidence="${c.id}">Not run.</div></div>
      <span class="lstat" data-status="${c.id}">pending</span>
    </li>`
  ).join("");
}

async function runLab() {
  state.labConsent = new RuntimeConsent({ ask: askConsent });
  renderLabList();
  const btn = $("#run-lab");
  btn.disabled = true;
  let pass = 0;
  let fail = 0;
  for (const check of LAB_CHECKS) {
    const item = $(`#lab-${check.id}`);
    const status = $(`[data-status="${check.id}"]`);
    const ev = $(`[data-evidence="${check.id}"]`);
    item.className = "lab-item running";
    status.textContent = "running";
    ev.textContent = "…";
    const t0 = performance.now();
    try {
      const detail = await check.run();
      item.className = "lab-item pass";
      status.textContent = `pass · ${Math.round(performance.now() - t0)}ms`;
      ev.textContent = detail;
      pass++;
    } catch (err) {
      item.className = "lab-item fail";
      status.textContent = "fail";
      ev.textContent = String(err.message || err);
      fail++;
    }
    await sleep(60);
  }
  const summary = $("#lab-summary");
  summary.className = `lab-summary ${fail ? "bad" : "good"}`;
  summary.textContent = `${pass} passed · ${fail} failed · labels: offline demo router unless a check says otherwise`;
  btn.disabled = false;
}

/* ------------------------------------------------------------------ settings */

function openSettings() {
  const s = state.settings;
  $$('input[name="router-mode"]').forEach((r) => { r.checked = r.value === s.router; });
  $("#set-base").value = s.baseUrl || "";
  $("#set-model").value = s.model || "";
  $("#set-key").value = s.key || "";
  $("#set-agent-calls").value = s.maxAgentCalls;
  $("#set-seconds").value = s.maxSeconds;
  $("#set-visitor").value = s.sly.visitor_name || "";
  $("#set-booking").value = s.sly.booking_code || "";
  $("#set-share-name").checked = !!s.shareVisitorName;
  $("#set-peer").value = s.peerOverride || "";
  $("#byok-fields").style.display = s.router === "byok" ? "" : "none";
  const mem = state.desk && state.desk.consentManager ? state.desk.consentManager.remembered() : [];
  $("#consent-memory").textContent = mem.length ? `Approved for this session: ${mem.join(", ")}` : "No origin approved in this session.";
  $("#settings-dialog").showModal();
}

function bindSettings() {
  $$('input[name="router-mode"]').forEach((r) =>
    r.addEventListener("change", () => {
      state.settings.router = r.value;
      $("#byok-fields").style.display = r.value === "byok" ? "" : "none";
      saveSettings();
    })
  );
  $("#set-base").addEventListener("change", (e) => { state.settings.baseUrl = e.target.value.trim(); saveSettings(); });
  $("#set-model").addEventListener("change", (e) => { state.settings.model = e.target.value.trim(); saveSettings(); });
  $("#set-key").addEventListener("change", (e) => { state.settings.key = e.target.value; saveSettings(); toast("Key stored in this browser only."); });
  $("#set-agent-calls").addEventListener("change", (e) => { state.settings.maxAgentCalls = Number(e.target.value) || 12; saveSettings(); });
  $("#set-seconds").addEventListener("change", (e) => { state.settings.maxSeconds = Number(e.target.value) || 90; saveSettings(); });
  $("#set-visitor").addEventListener("change", (e) => { state.settings.sly.visitor_name = e.target.value; saveSettings(); });
  $("#set-booking").addEventListener("change", (e) => { state.settings.sly.booking_code = e.target.value; saveSettings(); });
  $("#set-share-name").addEventListener("change", (e) => { state.settings.shareVisitorName = e.target.checked; saveSettings(); });
  $("#set-peer").addEventListener("change", (e) => {
    const v = e.target.value.trim();
    state.settings.peerOverride = v && v !== PEER_CDN ? v : "";
    if (v === PEER_CDN) e.target.value = "";
    saveSettings();
  });
  $("#reset-peer").addEventListener("click", () => {
    state.settings.peerOverride = "";
    $("#set-peer").value = "";
    saveSettings();
    toast("Peer binding reset to the published links.json value.");
  });
  $("#clear-key").addEventListener("click", () => {
    state.settings.key = "";
    $("#set-key").value = "";
    if (state.settings.router === "byok") state.settings.router = "demo";
    saveSettings();
    toast("Stored key deleted. Router switched to the offline demo.");
  });
  $("#forget-consent").addEventListener("click", () => {
    if (state.desk) state.desk.consentManager.reset();
    $("#consent-memory").textContent = "No origin approved in this session.";
    toast("Session approvals forgotten.");
  });
}

/* ------------------------------------------------------------------ navigation */

function go(view) {
  $$(".view").forEach((v) => v.classList.toggle("on", v.id === `view-${view}`));
  $$(".nav-btn").forEach((b) => b.classList.toggle("on", b.dataset.go === view));
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (view === "registry") renderRegistry();
}

/* ------------------------------------------------------------------ wiring */

function bindUI() {
  $$("[data-go]").forEach((el) => el.addEventListener("click", (e) => { e.preventDefault(); go(el.dataset.go); }));
  $("#settings-btn").addEventListener("click", openSettings);
  $("#router-chip").addEventListener("click", openSettings);
  $("#privacy-link").addEventListener("click", openSettings);
  $("#trace-clear").addEventListener("click", clearTrace);
  $("#run-lab").addEventListener("click", runLab);

  $("#chat-form").addEventListener("submit", (e) => {
    e.preventDefault();
    sendMessage($("#chat-input").value);
  });
  $("#chat-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage($("#chat-input").value);
    }
  });
  $("#chat-input").addEventListener("input", (e) => {
    e.target.style.height = "auto";
    e.target.style.height = Math.min(140, e.target.scrollHeight) + "px";
  });

  $("#audit-form").addEventListener("submit", (e) => {
    e.preventDefault();
    runAudit($("#audit-url").value);
  });
  $$("#audit-samples .sample").forEach((b) => b.addEventListener("click", () => runAudit(b.dataset.url)));

  document.addEventListener("click", (e) => {
    const t = e.target.closest("[data-act]");
    if (t) {
      const act = t.dataset.act;
      if (act === "ask-desk" && state.currentReport) {
        go("desk");
        sendMessage(`Audit ${state.currentReport.target.base}`);
      }
      if (act === "download-cert") downloadCertificate(JSON.parse($("#audit-report").dataset.cert || "null"));
      if (act === "reaudit" && state.currentReport) runAudit(state.currentReport.target.base);
      if (act === "open-registry") { go("registry"); renderRegistry(); }
      if (act === "open-report" && state.currentReport) {
        go("audit");
        renderReport(state.currentReport);
        $("#audit-status").textContent = `${state.currentReport.case_id} · grade ${state.currentReport.grade} (${state.currentReport.score}/100)`;
      }
      if (act === "ask-stamp") caseStampClick();
    }
    const dl = e.target.closest("[data-cert-download]");
    if (dl) downloadCertificate(allCertificates()[Number(dl.dataset.certDownload)]);
    const vf = e.target.closest("[data-cert-verify]");
    if (vf) verifyCertificate(Number(vf.dataset.certVerify));
  });

  $$("[data-qs]").forEach((b) =>
    b.addEventListener("click", () => {
      if (b.dataset.qs === "audit-peer") { go("audit"); runAudit(PEER_CDN); }
      if (b.dataset.qs === "audit-rogue") { go("audit"); runAudit("./samples/rogue/pocket"); }
      if (b.dataset.qs === "travel") { go("desk"); sendMessage("Which train should I take from Gyeongju to Busan tomorrow morning?"); }
    })
  );
}

async function loadSeed() {
  try {
    const res = await fetch("registry.json", { cache: "no-store" });
    if (!res.ok) return;
    const json = await res.json();
    state.seed = Array.isArray(json.entries) ? json.entries : [];
  } catch {
    state.seed = [];
  }
}

function renderChips() {
  const queries = (state.selfSite && state.selfSite.manifest && state.selfSite.manifest.networks && state.selfSite.manifest.networks[0] && state.selfSite.manifest.networks[0].sample_queries) || [];
  const chips = [
    ...queries.slice(0, 3).map((q) => ({ label: shortLabel(q), text: q })),
    { label: "Registry", text: "Show me the certificates in your registry." },
  ];
  $("#desk-chips").innerHTML = "";
  for (const c of chips) {
    const b = document.createElement("button");
    b.className = "chip-prompt";
    b.type = "button";
    b.textContent = c.label;
    b.addEventListener("click", () => sendMessage(c.text));
    $("#desk-chips").append(b);
  }
}

function shortLabel(text) {
  if (/Audit https/i.test(text)) return "Audit Meridian Line";
  if (/QuickPocket|safe to let/i.test(text)) return "Reject QuickPocket";
  if (/train|Busan/i.test(text)) return "Ask about a train";
  return text.length > 38 ? text.slice(0, 36) + "…" : text;
}

async function selfAudit() {
  const badge = $("#self-badge");
  try {
    const site = await state.desk.loadSite(BASE);
    state.selfSite = site;
    state.selfReport = site.report;
    badge.textContent = `self-audit ${site.report.grade} · ${site.report.score}/100`;
    badge.className = `self-badge ${site.report.grade === "A" ? "good" : site.report.grade === "F" ? "bad" : "warn"}`;
    badge.title = `This site audited itself at load: grade ${site.report.grade}, ${site.report.counts.pass} pass / ${site.report.counts.warn} warn / ${site.report.counts.fail} fail.`;
    return true;
  } catch (err) {
    badge.textContent = "self-audit failed";
    badge.className = "self-badge bad";
    appendMessage("agent", `This desk could not load its own published network, so the agent desk is unavailable. ${friendlyError(err)}`, { error: true });
    return false;
  }
}

async function boot() {
  loadSettings();
  loadRegistry();
  bindUI();
  bindSettings();
  renderLabList();
  clearTrace();
  updateRouterChip();
  updatePrivacyLine();
  setupDesk();
  await loadSeed();
  state.desk.seedRegistry = state.seed;
  state.desk.registry = state.local;
  renderRegistry();
  renderChips();
  const ok = await selfAudit();
  if (!ok) return;
  renderChips();
  const grade = state.selfReport ? state.selfReport.grade : "?";
  appendMessage(
    "agent",
    `Desk open. This site audited itself at grade ${grade} and runs on the ${state.settings.router === "byok" ? "router you configured" : "offline demo router"}. Paste an agent site URL, or take one of the prompts below.`
  );
  trace("ok", "ready", "self-audit complete · runtime loaded");
}

boot();
