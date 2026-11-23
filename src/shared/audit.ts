// Structured audit events. Every component sends them to the audit collector; the control panel
// reads them live. Events never contain credentials: only identifiers, scopes and outcomes.
export type AuditEvent = {
    at: string;
    component: string; // e.g. "gateway-aurora-outdoor", "orders", "login"
    action: string; // e.g. "session.verified", "orders.list", "refund.create"
    outcome: "ok" | "denied" | "error";
    sid?: string;
    clientId?: string;
    userId?: string;
    accountId?: string;
    scopes?: string[];
    requestId?: string;
    target?: string; // component called, for the sequence diagram
    detail?: string;
};

export interface AuditPort {
    emit(event: Omit<AuditEvent, "at" | "component"> & { at?: string }): void;
}

export class NoopAudit implements AuditPort {
    emit(): void {}
}

// Fire-and-forget delivery to the collector over the internal network.
export class HttpAudit implements AuditPort {
    private url: string;
    private component: string;
    private token: string;

    constructor(url: string, component: string, token: string) {
        this.url = url;
        this.component = component;
        this.token = token;
    }

    emit(event: Omit<AuditEvent, "at" | "component"> & { at?: string }): void {
        const body: AuditEvent = { at: event.at ?? new Date().toISOString(), component: this.component, ...event };
        void fetch(`${this.url}/events`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-admin-token": this.token },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(1000),
        }).catch(() => {});
    }
}
