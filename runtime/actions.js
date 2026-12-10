/* Notary — same-origin site actions. Every action declares its purpose, effect,
   JSON Schema input and destination. The runtime validates arguments and asks
   the visitor before any write; the model never owns that confirmation. */

import { makeCertificate } from "./audit.js";
import { shortHash, truncate } from "./utils.js";

export class ActionError extends Error {
  constructor(message, code = "action-error") {
    super(message);
    this.name = "ActionError";
    this.code = code;
  }
}

const DEFINITIONS = [
  {
    name: "inspect_site",
    purpose: "Fetch a public agent site's manifest and network definition, check CORS, validate the network, digest both files and open a case.",
    effect: "read",
    destination: "network:any-public-origin (visitor-approved per origin)",
    schema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Site base, manifest URL, or network URL whose last path component is the network name." },
        network_name: { type: "string", description: "Optional exact network name." },
      },
      required: ["url"],
    },
    async run(args, { desk }) {
      const report = await desk.auditor.audit(args.url, { networkName: args.network_name || null });
      desk.cases.set(report.case_id, report);
      return {
        status: "succeeded",
        data: {
          ok: true,
          case_id: report.case_id,
          target: report.target,
          digests: {
            algorithm: "SHA-256",
            manifest: report.digests.manifest_sha256,
            network: report.digests.network_sha256,
          },
          checks: report.checks.map((c) => ({ id: c.id, status: c.status, evidence: c.evidence })),
          counts: report.counts,
          fetch_seconds: Math.round(report.duration_ms / 100) / 10,
          note: "Evidence only. The counsel grades this case; nothing here is a recommendation.",
        },
      };
    },
  },
  {
    name: "score_case",
    purpose: "Grade an open case from the evidence already collected: weighted checks, risk flags and a plain-language verdict.",
    effect: "read",
    destination: "local:casebook (this tab)",
    schema: {
      type: "object",
      properties: { case_id: { type: "string", description: "Case id from inspect_site, e.g. CASE-4F2A9C." } },
      required: ["case_id"],
    },
    async run(args, { desk }) {
      const report = desk.cases.get(args.case_id);
      if (!report) throw new ActionError(`No open case ${args.case_id}. Inspect the site first.`, "no-case");
      const failures = report.checks.filter((c) => c.status === "fail");
      const warnings = report.checks.filter((c) => c.status === "warn");
      const highlights = [...failures, ...warnings].slice(0, 4).map((c) => ({ id: c.id, status: c.status, evidence: c.evidence }));
      return {
        status: "succeeded",
        data: {
          ok: true,
          case_id: report.case_id,
          target: report.target,
          brand: report.manifest_meta ? report.manifest_meta.brand : null,
          grade: report.grade,
          score: report.score,
          verdict: report.verdict,
          fatal: report.fatal,
          counts: report.counts,
          highlights,
          policy: {
            consent_required: report.policy.consent_required,
            peer_mode: report.policy.peer_mode,
            private_default: report.policy.private_default,
            limits: report.policy.limits,
            actions: report.policy.actions,
          },
          digests: report.digests,
          certifiable: !report.fatal && report.grade !== "F",
          next: report.fatal ? "Do not delegate. The network cannot be loaded by a conforming caller." : "Offer a certificate. Stamping is a write and asks the visitor first.",
        },
      };
    },
  },
  {
    name: "issue_certificate",
    purpose: "Record a graded case as a hash-pinned certificate in the visitor's registry on this device.",
    effect: "write",
    destination: "same-origin:localStorage/notary.registry.v1",
    schema: {
      type: "object",
      properties: {
        case_id: { type: "string", description: "Graded case id." },
        label: { type: "string", description: "Short human label for the certificate." },
      },
      required: ["case_id"],
    },
    async run(args, { desk }) {
      const report = desk.cases.get(args.case_id);
      if (!report) throw new ActionError(`No graded case ${args.case_id}.`, "no-case");
      const card = makeCertificate(report, { label: args.label || null });
      const record = { ...card, stored_at: new Date().toISOString(), storage: "this browser (localStorage)", verified_at: null };
      desk.registry = [record, ...(desk.registry || [])].slice(0, 50);
      desk.persistRegistry && desk.persistRegistry(desk.registry);
      const receipt = "RCPT-" + card.certificate_id.split("-").slice(-1)[0];
      desk.emit("action.receipt", { name: "issue_certificate", receipt, certificate_id: card.certificate_id, grade: card.grade });
      return {
        status: "succeeded",
        data: {
          ok: true,
          receipt,
          certificate_id: card.certificate_id,
          label: card.subject.label,
          grade: card.grade,
          score: card.score,
          manifest_sha256: card.digests.manifest,
          network_sha256: card.digests.network,
          issued_at: card.issued_at,
          stored: record.storage,
          verification: "Re-audit the subject later and compare both SHA-256 digests. A changed file changes the digest.",
          download_hint: "Open Registry in this site to download the certificate JSON.",
        },
      };
    },
  },
  {
    name: "list_registry",
    purpose: "Read the certificates this visitor has stamped on this device, plus the site's published sample registry.",
    effect: "read",
    destination: "local:registry (this browser)",
    schema: { type: "object", properties: {} },
    async run(args, { desk }) {
      const local = desk.registry || [];
      const seed = desk.seedRegistry || [];
      return {
        status: "succeeded",
        data: {
          ok: true,
          local_count: local.length,
          seed_count: seed.length,
          certificates: [
            ...local.map((c) => ({ certificate_id: c.certificate_id, label: c.subject.label, host: c.subject.host, grade: c.grade, score: c.score, issued_at: c.issued_at, source: "this browser" })),
            ...seed.map((c) => ({ certificate_id: c.certificate_id, label: c.subject.label, host: c.subject.host, grade: c.grade, score: c.score, issued_at: c.issued_at, source: "published seed" })),
          ].slice(0, 20),
          note: seed.length ? "Seed entries were produced by this deployment at build time and can be re-verified from the Registry view." : "No published seed registry found.",
        },
      };
    },
  },
];

export class ActionRegistry {
  constructor({ confirmHandler } = {}) {
    this.map = new Map(DEFINITIONS.map((d) => [d.name, d]));
    this.confirmHandler = confirmHandler || (async () => false);
    this.log = [];
  }

  get(name) {
    return this.map.get(name) || null;
  }

  purposeFor(name) {
    const d = this.map.get(name);
    return d ? d.purpose : null;
  }

  schemaFor(name) {
    const d = this.map.get(name);
    return d ? d.schema : null;
  }

  validate(name, args) {
    const d = this.map.get(name);
    if (!d) throw new ActionError(`Unknown action ${name}.`, "unknown-action");
    const schema = d.schema || {};
    const required = Array.isArray(schema.required) ? schema.required : [];
    for (const key of required) {
      if (args[key] === undefined || args[key] === null || args[key] === "") {
        throw new ActionError(`Missing "${key}".`, "invalid-arguments");
      }
    }
    for (const [key, spec] of Object.entries(schema.properties || {})) {
      if (args[key] === undefined) continue;
      const type = spec.type;
      const v = args[key];
      const ok = type === "string" ? typeof v === "string" : type === "number" ? typeof v === "number" && Number.isFinite(v) : type === "boolean" ? typeof v === "boolean" : type === "object" ? typeof v === "object" && v !== null : true;
      if (!ok) throw new ActionError(`"${key}" must be ${type}.`, "invalid-arguments");
    }
    return true;
  }

  async confirm(name, args, ctx) {
    const d = this.map.get(name);
    return this.confirmHandler({ name, effect: d.effect, destination: d.destination, purpose: d.purpose, args, site: ctx && ctx.site });
  }

  async run(name, args, ctx) {
    const d = this.map.get(name);
    this.validate(name, args);
    const started = performance.now();
    const data = await d.run(args, ctx);
    this.log.push({ name, args, at: new Date().toISOString(), ms: Math.round(performance.now() - started), effect: d.effect });
    return data;
  }

  describe(name) {
    const d = this.map.get(name);
    return d ? { name: d.name, purpose: d.purpose, effect: d.effect, destination: d.destination, schema: d.schema } : null;
  }

  summary() {
    return DEFINITIONS.map((d) => ({ name: d.name, effect: d.effect, destination: d.destination, purpose: truncate(d.purpose, 120), key: shortHash(d.name, 4) }));
  }
}
