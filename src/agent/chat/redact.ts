// What the model may see of a tool result: domain data only. Credentials and session identifiers
// are dropped by key and by shape before anything leaves for the model, and Company content is
// wrapped in a labelled block so it reads as data.

const SECRET_KEYS = /^(access_token|refresh_token|id_token|token|code|code_verifier|client_assertion|password|authorization|poppy-session|cookie|set-cookie|jti|sid|user_id|userid|account_id|accountid|api[_-]?key|x-api-key|idempotency[_-]key|request_uri|state)$/i;
const SECRET_SHAPES: [RegExp, string][] = [
    [/eyJ[\w-]{4,}\.[\w-]{4,}\.[\w-]*/g, "[rimosso]"], // JWT
    [/\bBearer\s+[\w.~+/=-]+/gi, "Bearer [rimosso]"],
    [/\bsk-ant-[\w-]+/g, "[rimosso]"],
    [/\b(code|access_token|refresh_token|client_assertion)=(?!\[rimosso\])[^&\s"]+/gi, "$1=[rimosso]"],
];

export function redact(value: unknown, depth = 0): unknown {
    if (depth > 8) return "…";
    if (typeof value === "string") return SECRET_SHAPES.reduce((s, [re, to]) => s.replace(re, to), value);
    if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
    if (value && typeof value === "object") {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value)) if (!SECRET_KEYS.test(k)) out[k] = redact(v, depth + 1);
        return out;
    }
    return value;
}

// The closing tag can't be forged by the Company's own text.
const neutralize = (s: string) => s.replace(/<\/?dati_negozio/gi, (m) => m.replace("<", "‹"));

// `shown`: the panel already draws these data as cards, set by code (never by the Company).
export function asCompanyData(source: string, data: unknown, maxChars: number, shown = false): string {
    let json = neutralize(JSON.stringify(redact(data)) ?? "null");
    if (json.length > maxChars) json = `${json.slice(0, maxChars)}… [troncato]`;
    return `<dati_negozio fonte="${neutralize(source).replace(/"/g, "'")}"${shown ? ' schede="visibili"' : ""}>${json}</dati_negozio>`;
}

// True when a text contains something shaped like a credential (used by tests and as a last check).
export function looksLikeSecret(text: string): boolean {
    return SECRET_SHAPES.some(([re]) => new RegExp(re.source, re.flags.replace("g", "")).test(text)) || /"(access_token|refresh_token|client_assertion|jti)"\s*:/.test(text);
}
