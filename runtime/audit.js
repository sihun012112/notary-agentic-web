/* Notary — fetches a target's published artifacts, digests them and builds a
   graded report. The fetcher is supplied by the caller so every third-party
   request passes one consent gate. */

import { parseTarget, resolveUrl, sha256Hex, caseId, uid } from "./utils.js";
import { buildReport, actionDeclarations } from "./validator.js";

export class AuditFailure extends Error {
  constructor(message, detail) {
    super(message);
    this.name = "AuditFailure";
    this.detail = detail || null;
  }
}

export class Auditor {
  constructor({ fetcher, emit = () => {} }) {
    this.fetcher = fetcher;
    this.emit = emit;
  }

  async audit(input, { networkName = null } = {}) {
    const target = parseTarget(input);
    const requested = networkName || target.networkName;
    const started = performance.now();
    this.emit("audit.start", { target: target.base, manifest_url: target.manifestUrl, requested });

    let manifestFetch;
    try {
      manifestFetch = await this.fetcher(target.manifestUrl, {
        purpose: "Read the site's published agent manifest",
        reason: "manifest",
        label: "agent-manifest.json",
      });
    } catch (err) {
      if (err && err.code === "consent-denied") throw err;
      manifestFetch = { ok: false, blocked: true, error: String(err.message || err), status: 0, text: "" };
    }

    const manifestOk = !!(manifestFetch.ok && manifestFetch.status === 200);
    let manifest = null;
    let manifestParseError = null;
    if (manifestOk) {
      try {
        manifest = JSON.parse(manifestFetch.text);
      } catch (err) {
        manifestParseError = err.message;
        manifest = null;
      }
    }

    const digests = {
      manifest_sha256: manifestOk ? await sha256Hex(manifestFetch.text) : null,
      network_sha256: null,
    };

    let networkEntry = null;
    let network = null;
    let networkUrl = null;
    let networkFetch = null;
    let networkOk = false;
    let networkParseError = null;
    let links = null;
    let linksStatus = 0;

    if (manifest && Array.isArray(manifest.networks)) {
      if (requested) networkEntry = manifest.networks.find((n) => n && n.name === requested) || null;
      else networkEntry = manifest.networks[0] || null;
    }

    if (networkEntry && typeof networkEntry.hocon === "string") {
      try {
        networkUrl = resolveUrl(target.base, networkEntry.hocon);
      } catch {
        networkUrl = null;
      }
    }

    if (networkUrl) {
      try {
        networkFetch = await this.fetcher(networkUrl, {
          purpose: "Read the network definition this site publishes for browsers",
          reason: "network",
          label: networkEntry.hocon,
        });
      } catch (err) {
        if (err && err.code === "consent-denied") throw err;
        networkFetch = { ok: false, blocked: true, error: String(err.message || err), status: 0, text: "" };
      }
      networkOk = !!(networkFetch.ok && networkFetch.status === 200);
      if (networkOk) {
        digests.network_sha256 = await sha256Hex(networkFetch.text);
        try {
          network = JSON.parse(networkFetch.text);
        } catch (err) {
          networkParseError = err.message;
          network = null;
        }
      }
    }

    // links.json is optional and only fetched when the network actually uses a
    // symbolic peer reference.
    const usesSymbolic =
      network &&
      Array.isArray(network.tools) &&
      network.tools.some((a) => {
        if (!a || !Array.isArray(a.tools)) return false;
        const names = network.tools.map((t) => t && t.name);
        return a.tools.some((r) => typeof r === "string" && !names.includes(r) && !/^https?:\/\//i.test(r));
      });
    if (usesSymbolic) {
      try {
        const linksFetch = await this.fetcher(resolveUrl(target.base, "links.json"), {
          purpose: "Read the publisher's peer-link map (optional)",
          reason: "links",
          label: "links.json",
          optional: true,
        });
        linksStatus = linksFetch.status || 0;
        if (linksFetch.ok && linksFetch.status === 200) {
          try {
            links = JSON.parse(linksFetch.text);
          } catch {
            links = null;
          }
        }
      } catch {
        linksStatus = 0;
      }
    }

    const sameOrigin = !!manifestFetch.sameOrigin;

    const report = buildReport({
      target,
      manifest,
      manifestText: manifestFetch.text,
      manifestUrl: target.manifestUrl,
      manifestStatus: manifestFetch.status || 0,
      manifestOk: !!manifest,
      network,
      networkText: networkFetch ? networkFetch.text : "",
      networkUrl,
      networkStatus: networkFetch ? networkFetch.status || 0 : 0,
      networkOk: !!network,
      networkEntry,
      links,
      linksStatus,
      cors: { crossOrigin: !sameOrigin, ok: manifestFetch.ok, acao: manifestFetch.acao || null, blocked: !!manifestFetch.blocked },
      fetchError:
        !manifestFetch.ok
          ? { stage: "manifest", message: manifestFetch.blocked ? `The browser blocked the request (CORS or network): ${manifestFetch.error || "no response"}` : `HTTP ${manifestFetch.status}${manifestFetch.error ? ` — ${manifestFetch.error}` : ""}`, blocked: !!manifestFetch.blocked }
          : !networkFetch
            ? { stage: "network", message: networkEntry ? "The network definition could not be requested." : "No network entry has a usable hocon location." }
            : !networkFetch.ok
              ? { stage: "network", message: networkFetch.blocked ? `The browser blocked the network definition (CORS or network): ${networkFetch.error || "no response"}` : `HTTP ${networkFetch.status}${networkFetch.error ? ` — ${networkFetch.error}` : ""}` }
              : null,
      digests,
      sameOrigin,
    });

    const id = caseId();
    const full = {
      case_id: id,
      ...report,
      parse: { manifest_error: manifestParseError, network_error: networkParseError },
      fetched: {
        manifest_bytes: manifestFetch.text ? manifestFetch.text.length : 0,
        network_bytes: networkFetch && networkFetch.text ? networkFetch.text.length : 0,
        links_status: linksStatus,
      },
      duration_ms: Math.round(performance.now() - started),
      manifest_raw: manifest,
      network_raw: network,
      links_raw: links,
      manifest_text: manifestFetch.text || "",
      network_text: networkFetch ? networkFetch.text || "" : "",
      action_declarations: manifest ? [...actionDeclarations(manifest).values()] : [],
    };

    this.emit("audit.complete", { case_id: id, grade: full.grade, score: full.score, target: full.target, report: full });
    return full;
  }
}

export function makeCertificate(report, { label = null, issuer = "Notary" } = {}) {
  if (!report || !report.grade) throw new AuditFailure("There is no graded case to certify.");
  if (report.fatal || report.grade === "F") throw new AuditFailure("A rejected case cannot be certified. Fix the fatal checks first.");
  const issued = new Date().toISOString();
  return {
    schema: "notary.trust-card/1",
    certificate_id: "NT-" + issued.slice(0, 10).replaceAll("-", "") + "-" + uid("").replace(/^-/, "").slice(0, 6),
    issuer: { name: issuer, site: location.origin + location.pathname.replace(/index\.html$/, ""), version: "1.0.0" },
    issued_at: issued,
    subject: {
      label: label || (report.manifest_meta && report.manifest_meta.brand) || report.target.network || report.target.host || "agent site",
      host: report.target.host,
      site: report.target.base,
      network: report.target.network,
      front_man: report.target.front_man,
      manifest_url: report.target.manifest_url,
      network_url: report.target.network_url,
    },
    grade: report.grade,
    score: report.score,
    verdict: report.verdict,
    digests: {
      algorithm: "SHA-256",
      manifest: report.digests.manifest_sha256,
      network: report.digests.network_sha256,
    },
    checks: report.checks.map((c) => ({ id: c.id, spec: c.spec, status: c.status, weight: c.w, evidence: c.evidence })),
    policy: report.policy,
    risks: report.risks,
    scope: "Derived only from the public files fetched at issued_at. Not a security audit, not an endorsement, and not a guarantee of future behaviour. Re-run and compare digests before relying on it.",
    verification: "Re-audit the subject and compare both SHA-256 digests. Any change in the published files changes the digests.",
  };
}
