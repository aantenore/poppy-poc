// Sign-in and consent pages for Direct Sign-In (spec 4.2, 4.7, 10.8; kit patterns/sign-in.md).
// The User signs in on the group's own page and approves some or all of the requested scopes.
import type { IncomingMessage, ServerResponse } from "node:http";
import type Provider from "oidc-provider";
import type { AppConfig } from "../shared/config.ts";
import type { AuditPort } from "../shared/audit.ts";
import type { Account } from "../shared/seed.ts";

export type GrantRecord = { grantId: string; accountId: string; clientId: string; clientName: string; scopes: string[]; createdAt: string; revokedAt?: string };

export type InteractionDeps = {
    provider: Provider;
    config: AppConfig;
    accounts: Account[];
    checkPassword: (username: string, password: string) => Account | undefined;
    grants: GrantRecord[];
    resources: () => string[]; // every resource the group offers Personal Agents (4.5)
    audit: AuditPort;
};

const SECURITY_HEADERS = {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
};

export function escapeHtml(s: string): string {
    return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
        size += (c as Buffer).length;
        if (size > 16384) throw new Error("form too large");
        chunks.push(c as Buffer);
    }
    return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

function layout(title: string, body: string): string {
    return `<!doctype html><html lang="it"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:34rem;margin:2rem auto;padding:0 1rem;line-height:1.5}
.warn{background:#fff4d6;border:1px solid #e0b84d;padding:.6rem .8rem;border-radius:6px}
label{display:block;margin:.4rem 0}button{padding:.5rem 1rem;margin-right:.5rem}.hint{color:#555;font-size:.9em}</style></head>
<body><p class="hint">Aurora Retail Group · accesso</p>${body}</body></html>`;
}

function clientHost(clientId: string): string {
    try {
        return new URL(clientId).host;
    } catch {
        return clientId;
    }
}

// Heading and warning on both pages: anyone can start a sign-in and send the link (10.8, guides).
function agentBanner(name: string, clientId: string): string {
    return `<h1>${escapeHtml(name)} vuole collegarsi al tuo account Aurora</h1>
<p>Agente: <strong>${escapeHtml(name)}</strong> (${escapeHtml(clientHost(clientId))})</p>
<p class="warn">Continua solo se hai appena chiesto tu a ${escapeHtml(name)} di farlo. Se non sei stato tu, annulla.</p>`;
}

export async function handleInteraction(req: IncomingMessage, res: ServerResponse, deps: InteractionDeps): Promise<void> {
    const { provider, config } = deps;
    const url = new URL(req.url ?? "/", "http://x");
    const [, , uid, action] = url.pathname.split("/");
    let details;
    try {
        details = await provider.interactionDetails(req, res);
    } catch {
        res.writeHead(400, SECURITY_HEADERS).end(layout("Richiesta scaduta", "<h1>La richiesta di accesso è scaduta</h1><p>Torna al tuo agente e riprova.</p>"));
        return;
    }
    if (details.uid !== uid) {
        res.writeHead(400, SECURITY_HEADERS).end(layout("Errore", "<h1>Richiesta non valida</h1>"));
        return;
    }
    if (process.env.DEBUG_INTERACTIONS) console.log(JSON.stringify({ prompt: details.prompt, params: { scope: details.params.scope, resource: details.params.resource }, result: details.result }));
    const client = await provider.Client.find(details.params.client_id);
    const clientName: string = client?.clientName ?? details.params.client_id;
    const clientId: string = details.params.client_id;
    const requested: string[] = String(details.params.scope ?? "").split(" ").filter(Boolean);

    if (req.method === "POST" && action === "abort") {
        await readForm(req);
        deps.audit.emit({ action: "signin.declined", outcome: "denied", clientId, detail: "l'utente ha annullato" });
        await provider.interactionFinished(req, res, { error: "access_denied", error_description: "L'utente ha rifiutato" }, { mergeWithLastSubmission: false });
        return;
    }

    if (details.prompt.name === "login") {
        if (req.method === "POST" && action === "login") {
            const form = await readForm(req);
            const account = deps.checkPassword(form.get("username") ?? "", form.get("password") ?? "");
            if (!account) {
                deps.audit.emit({ action: "signin.login", outcome: "denied", clientId, detail: "credenziali errate" });
                res.writeHead(401, SECURITY_HEADERS).end(loginPage(uid, clientName, clientId, "Nome utente o password errati."));
                return;
            }
            deps.audit.emit({ action: "signin.login", outcome: "ok", clientId, accountId: account.accountId });
            await provider.interactionFinished(req, res, { login: { accountId: account.accountId } }, { mergeWithLastSubmission: false });
            return;
        }
        res.writeHead(200, SECURITY_HEADERS).end(loginPage(uid, clientName, clientId));
        return;
    }

    if (details.prompt.name === "consent") {
        if (req.method === "POST" && action === "confirm") {
            const form = await readForm(req);
            // 4.7: never more than requested; at least one scope, otherwise it's a decline.
            const approved = form.getAll("scope").filter((s) => requested.includes(s));
            if (approved.length === 0) {
                deps.audit.emit({ action: "signin.consent", outcome: "denied", clientId, accountId: details.session?.accountId, detail: "nessuno scope approvato" });
                await provider.interactionFinished(req, res, { error: "access_denied", error_description: "Nessuno scope approvato" }, { mergeWithLastSubmission: false });
                return;
            }
            const accountId: string = details.session.accountId;
            const grant = new provider.Grant({ accountId, clientId });
            // 4.5: a sign-in without resource covers every resource offered to Personal Agents.
            for (const resource of deps.resources()) grant.addResourceScope(resource, approved.join(" "));
            // The library also tracks the requested scopes at the issuer level.
            grant.addOIDCScope(approved.join(" "));
            const grantId = await grant.save();
            deps.grants.push({ grantId, accountId, clientId, clientName, scopes: approved, createdAt: new Date().toISOString() });
            deps.audit.emit({ action: "signin.consent", outcome: "ok", clientId, accountId, scopes: approved });
            await provider.interactionFinished(req, res, { consent: { grantId } }, { mergeWithLastSubmission: true });
            return;
        }
        res.writeHead(200, SECURITY_HEADERS).end(consentPage(uid, clientName, clientId, requested, config));
        return;
    }
    res.writeHead(400, SECURITY_HEADERS).end(layout("Errore", "<h1>Passaggio non previsto</h1>"));
}

function loginPage(uid: string, name: string, clientId: string, error?: string): string {
    return layout(
        "Accedi",
        `${agentBanner(name, clientId)}
<h2>Accedi ad Aurora</h2>${error ? `<p class="warn">${escapeHtml(error)}</p>` : ""}
<form method="post" action="/interaction/${escapeHtml(uid)}/login" autocomplete="off">
<label>Nome utente <input name="username" required></label>
<label>Password <input name="password" type="password" required></label>
<button type="submit">Accedi</button></form>
<form method="post" action="/interaction/${escapeHtml(uid)}/abort"><button type="submit">Annulla</button></form>`,
    );
}

function consentPage(uid: string, name: string, clientId: string, requested: string[], config: AppConfig): string {
    const effect = { none: "non modifica nulla", reversible: "modifiche annullabili", irreversible: "azioni non annullabili" } as const;
    const items = requested
        .map((s) => {
            const def = config.scopes[s];
            const hint = def?.hints ? ` <span class="hint">(${effect[def.hints.changes]}${def.hints.personal_data ? ", dati personali" : ""})</span>` : "";
            return `<label><input type="checkbox" name="scope" value="${escapeHtml(s)}" checked> <strong>${escapeHtml(def?.description ?? s)}</strong>${hint}</label>`;
        })
        .join("\n");
    const days = Math.round(config.tokens.refreshTokenSeconds / 86400);
    return layout(
        "Autorizza",
        `${agentBanner(name, clientId)}
<h2>Cosa potrà fare</h2>
<form method="post" action="/interaction/${escapeHtml(uid)}/confirm">${items}
<p class="hint">L'accesso dura al massimo ${days} giorni e puoi revocarlo in qualsiasi momento da "App collegate".</p>
<button type="submit">Autorizza</button></form>
<form method="post" action="/interaction/${escapeHtml(uid)}/abort"><button type="submit">Rifiuta</button></form>`,
    );
}
