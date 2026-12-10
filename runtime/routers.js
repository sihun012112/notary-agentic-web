/* Two routers with the same interface.
   - DemoRouter: a deterministic, rule-based planner. It makes no model call and
     ships no key, but every tool it calls is real. It exists so a judge can run
     the whole product offline and see the same traces.
   - ByokRouter: OpenAI-compatible chat completions with streaming and function
     calling, called directly from the browser with the visitor's own key. */

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function lastUser(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") return String(messages[i].content || "");
  }
  return "";
}

function toolResults(messages) {
  const names = new Map();
  for (const m of messages) {
    if (m.role === "assistant" && Array.isArray(m.tool_calls)) {
      for (const c of m.tool_calls) names.set(c.id, c.function && c.function.name);
    }
  }
  const out = [];
  for (const m of messages) {
    if (m.role === "tool") out.push({ name: names.get(m.tool_call_id) || m.name, result: parseJson(m.content) || { status: "error", reason: "unreadable tool result" } });
  }
  return out;
}

function firstUrl(text) {
  const m = String(text).match(/https?:\/\/[^\s<>"')\],]+/i);
  return m ? m[0].replace(/[.;]+$/, "") : null;
}

function caseIdIn(text) {
  const m = String(text).match(/CASE-[0-9A-F]{6}/i);
  return m ? m[0].toUpperCase() : null;
}

function call(id, name, args) {
  return { content: "", tool_calls: [{ id: `${id}_${name}_${Math.random().toString(36).slice(2, 7)}`, type: "function", function: { name, arguments: JSON.stringify(args || {}) } }] };
}

async function stream(text, onToken) {
  if (!onToken) return;
  const chunks = String(text).match(/.{1,14}/gs) || [String(text)];
  for (const chunk of chunks) {
    onToken(chunk);
    await new Promise((r) => setTimeout(r, 9));
  }
}

const money = (n) => "₩" + Number(n).toLocaleString("en-US");

function composeAudit(score) {
  if (!score || score.ok === false) return `The inspection did not finish. ${score && score.reason ? score.reason : "No evidence was collected."}`;
  const lines = [];
  lines.push(`Grade ${score.grade} · ${score.score}/100 — ${score.brand || score.target.host || score.target.base}`);
  const verdict = String(score.verdict || "").split(". ")[0];
  if (verdict) lines.push(verdict + ".");
  const hs = (score.highlights || []).slice(0, 3);
  if (hs.length) {
    lines.push("");
    for (const h of hs) lines.push(`• ${h.status === "fail" ? "Fail" : "Gap"} — ${h.evidence}`);
  } else {
    lines.push("");
    lines.push(`• All ${score.counts.pass} scored checks passed. No unresolved references, no open peer policy, no credential in the manifest.`);
  }
  lines.push("");
  lines.push(`Policy — peers: ${score.policy.peer_mode}; private context: ${score.policy.private_default}; step limit: ${score.policy.limits.max_steps ?? "none"}.`);
  lines.push(`Digest — manifest ${String(score.digests.manifest_sha256 || "").slice(0, 16)}…`);
  lines.push("");
  lines.push(score.certifiable ? `Say "issue the certificate" if you want it stamped in your registry.` : "Do not delegate to this site.");
  return lines.join("\n");
}

function composeReceipt(data) {
  if (!data || data.ok === false) return `The certificate was not stamped. ${data && data.reason ? data.reason : ""}`.trim();
  return [
    `Stamped. ${data.certificate_id} · grade ${data.grade} · ${data.score}/100.`,
    `Label: ${data.label}. Stored in ${data.stored}. Receipt ${data.receipt}.`,
    `Digest ${String(data.manifest_sha256 || "").slice(0, 16)}… — re-run the audit later and compare before you rely on it.`,
  ].join("\n");
}

function composeRegistry(data) {
  if (!data || data.ok === false) return `I could not read the registry. ${data && data.reason ? data.reason : ""}`.trim();
  const list = (data.certificates || []).slice(0, 6);
  if (!list.length) return "The registry is empty. Audit a site and stamp its certificate to start one.";
  return [
    `${data.local_count} stamped here, ${data.seed_count} in the published seed.`,
    "",
    ...list.map((c) => `• ${c.grade} ${c.score} · ${c.label} — ${c.certificate_id} (${c.source})`),
  ].join("\n");
}

function composePeer(data) {
  if (!data || data.ok === false) return `I could not complete that through the peer. ${data && data.reason ? data.reason : ""}`.trim();
  const p = data.peer || {};
  const withheld = data.private_context ? data.private_context.withheld : 0;
  return [
    String(data.answer || "").trim(),
    "",
    `— ${p.host || "peer"} network "${p.network}" ran in this browser. Your router key was not sent to it${withheld ? `; ${withheld} private field${withheld > 1 ? "s were" : " was"} withheld` : ""}.`,
  ].join("\n");
}

function composeDepartures(data, from, to, text) {
  if (!data || data.status === "error") return `I could not read the timetable. ${data && data.reason ? data.reason : ""}`.trim();
  const rows = Array.isArray(data.rows) ? data.rows : [];
  if (!rows.length) return `The published timetable has no ${from} to ${to} departures. It covers Gyeongju, Busan, Ulsan and Pohang.`;
  let filtered = rows;
  if (/morning/i.test(text)) filtered = rows.filter((r) => parseInt(r.depart, 10) < 12);
  if (/evening|night/i.test(text)) filtered = rows.filter((r) => parseInt(r.depart, 10) >= 17);
  const pick = (filtered.length ? filtered : rows).slice(0, 3);
  const when = data.updated ? new Date(data.updated).toISOString().slice(0, 10) : "published";
  return [
    `${from} → ${to}, next departures (timetable of ${when}):`,
    ...pick.map((r) => `• ${r.depart} → ${r.arrive} · ${r.id} · ${r.duration_min} min · ${money(r.fare_krw)} · platform ${r.platform} · ${r.seats_left} seats`),
    "",
    "Fares and times come from Meridian Line's published timetable. Booking is not available to remote agents.",
  ].join("\n");
}

export class DemoRouter {
  constructor() {
    this.name = "offline-demo";
    this.calls = 0;
  }

  async chat({ messages, tools, agent, onToken }) {
    this.calls++;
    const user = lastUser(messages);
    const results = toolResults(messages);
    const last = results[results.length - 1];
    const available = new Set((tools || []).map((t) => t.function.name));
    const pick = (name, args) => (available.has(name) ? call("demo", name, args) : null);
    let reply = null;

    if (agent === "clerk") {
      if (!last) {
        const travel = /(train|departure|timetable|fare|platform|meridian|busan|gyeongju|ulsan|pohang|기차|출발|부산|경주)/i.test(user);
        const registry = /(registry|certificates?|stamped|목록|저장된)/i.test(user) && /(show|list|what|which|read|보여|뭐)/i.test(user);
        const url = firstUrl(user);
        if (url && /(audit|check|trust|safe|vet|inspect|ok|위험|확인|검사|안전)/i.test(user)) reply = pick("inspector", { request: user });
        else if (url) reply = pick("inspector", { request: user });
        else if (registry) reply = pick("registrar", { action: "list" });
        else if (/^(issue|stamp|record|save|발급|저장)/i.test(user.trim())) {
          const id = caseIdIn(user);
          reply = id ? pick("registrar", { action: "issue", case_id: id, label: "" }) : { content: "Name the case id from the audit you want stamped. Example: issue certificate for CASE-4F2A9C." };
        } else if (travel) reply = pick("peer_meridian_transit", { request: user });
        else reply = { content: "I can do three things: audit an agent site you name (paste its URL), show the certificates in your registry, or reach Meridian Line's agent for a timetable question. Which one?" };
      } else {
        const inner = parseJson(last.result && last.result.data && last.result.data.answer) || (last.result && last.result.data) || null;
        if (last.name === "inspector") {
          if (!inner || inner.ok === false) reply = { content: `I could not finish the inspection. ${inner && inner.reason ? inner.reason : "No evidence was returned."}` };
          else reply = pick("counsel", { case_id: inner.case_id });
        } else if (last.name === "counsel") {
          reply = { content: composeAudit(inner) };
        } else if (last.name === "registrar") {
          const registrarPayload = inner;
          if (registrarPayload && registrarPayload.certificate_id) reply = { content: composeReceipt(registrarPayload) };
          else reply = { content: composeRegistry(registrarPayload) };
        } else if (last.name === "peer_meridian_transit") {
          reply = { content: composePeer(last.result && last.result.data ? last.result.data : last.result) };
        } else if (last.result && last.result.status === "cancelled") {
          reply = { content: "Nothing was recorded. The write was cancelled before it ran." };
        } else {
          reply = { content: "That step returned something I cannot use. Nothing was changed." };
        }
      }
    }

    if (agent === "inspector") {
      if (!last) {
        const url = firstUrl(user);
        reply = url ? pick("inspect_site", { url }) : { content: "I need a URL to inspect. Paste the agent site's address." };
      } else {
        const data = last.result && last.result.data ? last.result.data : { ok: false, reason: last.result && last.result.reason };
        reply = { content: JSON.stringify(last.result && last.result.status === "succeeded" ? data : { ok: false, reason: last.result && last.result.reason }) };
      }
    }

    if (agent === "counsel") {
      if (!last) {
        const id = caseIdIn(user);
        reply = id ? pick("score_case", { case_id: id }) : { content: JSON.stringify({ ok: false, reason: "No case id in the request." }) };
      } else {
        reply = { content: JSON.stringify(last.result && last.result.status === "succeeded" ? last.result.data : { ok: false, reason: last.result && last.result.reason }) };
      }
    }

    if (agent === "registrar") {
      if (!last) {
        const id = caseIdIn(user);
        const wantsList = /\blist\b|show|read|registry/i.test(user) && !id;
        if (wantsList) reply = pick("list_registry", {});
        else if (id) {
          const m = user.match(/for\s+([A-Za-z][A-Za-z0-9 ._-]{2,40})$/i);
          const label = m && !/^CASE-/i.test(m[1]) ? m[1].trim() : "";
          reply = pick("issue_certificate", { case_id: id, label });
        } else reply = pick("list_registry", {});
      } else {
        reply = { content: JSON.stringify(last.result && last.result.status === "succeeded" ? last.result.data : { ok: false, reason: last.result && last.result.reason }) };
      }
    }

    if (agent === "transit_desk") {
      if (!last) {
        if (/(hold|book|reserve|seat|예약|좌석)/i.test(user)) reply = pick("hold_seat", { departure_id: "ML-713", passengers: 1 });
        else {
          const from = (user.match(/(?:from|at)\s+([A-Z][a-z]+)/) || [])[1] || "Gyeongju";
          const to = (user.match(/(?:to|for)\s+([A-Z][a-z]+)/) || [])[1] || "Busan";
          reply = pick("timetable", { request: user, from, to }) || { content: "The timetable is unavailable." };
        }
      } else if (last.name === "timetable") {
        const inner = parseJson(last.result && last.result.data && last.result.data.answer) || (last.result && last.result.data);
        const from = (user.match(/(?:from|at)\s+([A-Z][a-z]+)/) || [])[1] || "Gyeongju";
        const to = (user.match(/(?:to|for)\s+([A-Z][a-z]+)/) || [])[1] || "Busan";
        reply = { content: composeDepartures(inner, from, to, user) };
      } else if (last.name === "hold_seat") {
        const reason = (last.result && last.result.reason) || "the action is not available to this caller";
        reply = { content: `I could not hold a seat. ${reason}\n\nNo seat was held. Booking is on meridian.example's own page.` };
      } else {
        reply = { content: "I can answer timetable questions from Meridian Line's published data." };
      }
    }

    if (agent === "timetable") {
      if (!last) {
        const from = (user.match(/(?:from|at)\s+([A-Z][a-z]+)/) || [])[1] || "Gyeongju";
        const to = (user.match(/(?:to|for)\s+([A-Z][a-z]+)/) || [])[1] || "Busan";
        reply = pick("departures", { from, to }) || { content: JSON.stringify({ ok: false, reason: "No timetable tool." }) };
      } else {
        reply = { content: JSON.stringify(last.result && last.result.status === "succeeded" ? last.result.data : { ok: false, reason: last.result && last.result.reason }) };
      }
    }

    if (!reply) reply = { content: "I do not have a capability for that in this network." };
    if (!reply.tool_calls && reply.content) await stream(reply.content, onToken);
    return reply;
  }
}

export class ByokRouter {
  constructor({ baseUrl, model, apiKey }) {
    this.baseUrl = String(baseUrl || "").replace(/\/+$/, "");
    this.model = model;
    this.apiKey = apiKey;
    this.name = "byok-openai-compatible";
  }

  endpoint() {
    if (/\/chat\/completions$/.test(this.baseUrl)) return this.baseUrl;
    return this.baseUrl + "/chat/completions";
  }

  async chat({ messages, tools, onToken }) {
    if (!this.apiKey) throw new Error("No API key is set. Add one in Settings, or switch to the offline demo router.");
    const body = {
      model: this.model,
      messages: messages.map((m) => {
        const out = { role: m.role, content: m.content ?? "" };
        if (m.tool_calls) out.tool_calls = m.tool_calls;
        if (m.role === "tool") {
          out.tool_call_id = m.tool_call_id;
          if (m.name) out.name = m.name;
        }
        return out;
      }),
      tools: tools && tools.length ? tools : undefined,
      tool_choice: tools && tools.length ? "auto" : undefined,
      temperature: 0.2,
      stream: true,
    };
    let res;
    try {
      res = await fetch(this.endpoint(), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify(body),
      });
    } catch (err) {
      throw new Error(`The router could not be reached from the browser. It may not allow cross-origin requests (CORS). ${err.message || ""}`.trim());
    }
    if (!res.ok) {
      let detail = "";
      try {
        const j = await res.json();
        detail = (j.error && (j.error.message || j.error.type)) || "";
      } catch {
        detail = await res.text().catch(() => "");
      }
      throw new Error(`Router returned HTTP ${res.status}${detail ? `: ${String(detail).slice(0, 180)}` : ""}`);
    }

    const ctype = res.headers.get("content-type") || "";
    if (!ctype.includes("event-stream")) {
      const j = await res.json();
      const msg = (j.choices && j.choices[0] && j.choices[0].message) || {};
      const content = msg.content || "";
      if (content && onToken) onToken(content);
      return { content, tool_calls: msg.tool_calls || [] };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let content = "";
    const calls = [];
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split("\n\n");
      buffer = parts.pop() || "";
      for (const part of parts) {
        for (const line of part.split("\n")) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const payload = trimmed.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          let evt;
          try {
            evt = JSON.parse(payload);
          } catch {
            continue;
          }
          const delta = evt.choices && evt.choices[0] && evt.choices[0].delta;
          if (!delta) continue;
          if (typeof delta.content === "string" && delta.content) {
            content += delta.content;
            if (onToken) onToken(delta.content);
          }
          if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
              const i = Number.isInteger(tc.index) ? tc.index : calls.length;
              if (!calls[i]) calls[i] = { id: "", type: "function", function: { name: "", arguments: "" } };
              if (tc.id) calls[i].id = tc.id;
              if (tc.function) {
                if (tc.function.name) calls[i].function.name += tc.function.name;
                if (tc.function.arguments) calls[i].function.arguments += tc.function.arguments;
              }
            }
          }
        }
      }
    }
    return { content, tool_calls: calls.filter((c) => c && c.function && c.function.name) };
  }
}
