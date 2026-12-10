/* Notary runtime — small helpers shared by the validator and the engine. */

export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function shortHash(hex, n = 12) {
  return hex ? hex.slice(0, n) : "—";
}

export function safeJson(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

/* The page's own base lets the desk's bundled samples ("./samples/rogue/pocket")
   resolve to this deployment instead of a bogus "https://." host. */
function documentBase() {
  try {
    if (typeof document !== "undefined" && document.baseURI) return document.baseURI;
  } catch { /* ignore */ }
  try {
    if (typeof location !== "undefined" && location.href) return location.href;
  } catch { /* ignore */ }
  return undefined;
}

export function normalizeBase(input) {
  const raw = String(input || "").trim();
  if (!raw) throw new Error("Enter a URL.");
  const docBase = documentBase();
  let url;
  try {
    url = new URL(raw, docBase);
  } catch {
    try {
      url = new URL("https://" + raw, docBase);
    } catch {
      throw new Error("That is not a URL.");
    }
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Only http(s) URLs can be audited.");
  return url;
}

/* A target may be a site base, a manifest URL, or a network identifier
   (the last path component is the network name, per MVP §3.2). */
export function parseTarget(input) {
  const u = normalizeBase(input);
  const path = u.pathname;
  if (path.endsWith("/agent-manifest.json")) {
    const base = new URL(u.href);
    base.pathname = path.slice(0, -"agent-manifest.json".length);
    base.search = "";
    base.hash = "";
    return { manifestUrl: u.href, base: base.href, networkName: null, kind: "manifest" };
  }
  if (path.endsWith("/")) {
    const base = new URL(u.href);
    base.search = "";
    base.hash = "";
    return { manifestUrl: new URL("agent-manifest.json", base.href).href, base: base.href, networkName: null, kind: "site" };
  }
  const parts = path.split("/");
  const name = decodeURIComponent(parts.pop() || "");
  const base = new URL(u.href);
  base.pathname = parts.join("/") + "/";
  base.search = "";
  base.hash = "";
  return { manifestUrl: new URL("agent-manifest.json", base.href).href, base: base.href, networkName: name || null, kind: "network" };
}

export function resolveUrl(base, ref) {
  return new URL(ref, base).href;
}

export function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

export function isSameOrigin(url, base = location.href) {
  try {
    const a = new URL(url);
    const b = new URL(base);
    return a.origin === b.origin || (a.hostname === b.hostname && a.protocol === b.protocol && a.port === b.port);
  } catch {
    return false;
  }
}

export function uid(prefix = "id") {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  return prefix + "-" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

export function caseId() {
  const bytes = crypto.getRandomValues(new Uint8Array(3));
  return "CASE-" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

export function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function prettyJson(value) {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function truncate(text, n = 140) {
  const s = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}
