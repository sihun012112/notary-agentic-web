/* Consent for third-party origins. Default is to ask; an approval is scoped to
   the destination origin for the current browser session, never persisted. */

export class RuntimeConsent {
  constructor({ ask }) {
    this.ask = ask;
    this.session = new Map();
    this.log = [];
  }

  async request({ origin, purpose, url, label }) {
    if (this.session.has(origin)) return this.session.get(origin);
    let decision = false;
    try {
      decision = await this.ask({ origin, purpose, url, label });
    } catch {
      decision = false;
    }
    const granted = decision === "session" || decision === "once" || decision === true;
    this.log.push({ origin, purpose, url, decision: granted ? (decision === "once" ? "once" : "session") : "denied", at: new Date().toISOString() });
    if (decision === "session") this.session.set(origin, true);
    return granted;
  }

  reset() {
    this.session.clear();
    this.log.push({ reset: true, at: new Date().toISOString() });
  }

  remembered() {
    return [...this.session.keys()];
  }
}
