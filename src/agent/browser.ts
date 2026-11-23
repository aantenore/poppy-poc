// Simulated browsers. The User's browser (Marta signing in on the Company's own pages) and the
// Personal Agent's own browser (section 6) are separate, each with its own cookie jar.
import type { AgentHttp, AgentResponse } from "./http.ts";
import type { UserBrowser } from "./oauth.ts";

export class CookieJar {
    private jar = new Map<string, Map<string, string>>(); // host -> name -> value

    store(host: string, setCookie: string | undefined): void {
        if (!setCookie) return;
        // Node joins multiple Set-Cookie headers with ", "; split on cookie boundaries.
        for (const raw of setCookie.split(/,(?=\s*[A-Za-z0-9_.\-]+=)/)) {
            const [pair, ...attrs] = raw.trim().split(";");
            const i = pair.indexOf("=");
            if (i < 0) continue;
            const name = pair.slice(0, i).trim();
            const value = pair.slice(i + 1).trim();
            const expired = attrs.some((a) => /^\s*max-age=0/i.test(a)) || value === "";
            const m = this.jar.get(host) ?? new Map();
            if (expired) m.delete(name);
            else m.set(name, value);
            this.jar.set(host, m);
        }
    }

    header(host: string): string | undefined {
        const m = this.jar.get(host);
        if (!m || m.size === 0) return undefined;
        return [...m].map(([k, v]) => `${k}=${v}`).join("; ");
    }

    names(host: string): string[] {
        return [...(this.jar.get(host)?.keys() ?? [])];
    }
}

export class SimBrowser {
    readonly cookies = new CookieJar();
    protected http: AgentHttp;
    constructor(http: AgentHttp) {
        this.http = http;
    }

    async request(method: string, url: string, form?: Record<string, string> | URLSearchParams): Promise<AgentResponse> {
        const host = new URL(url).host;
        const cookie = this.cookies.header(host);
        const res = await this.http.send(method, url, {
            headers: { accept: "text/html", ...(cookie ? { cookie } : {}) },
            form,
        });
        this.cookies.store(host, res.headers["set-cookie"]);
        return res;
    }

    // Follows redirects until `stop` matches the next location; returns the final response or URL.
    async follow(res: AgentResponse, stop?: (location: string) => boolean): Promise<{ res: AgentResponse; stoppedAt?: string }> {
        let current = res;
        for (let i = 0; i < 10 && current.status >= 300 && current.status < 400; i++) {
            const next = new URL(current.headers.location ?? "", current.url).href;
            if (stop?.(next)) return { res: current, stoppedAt: next };
            current = await this.request("GET", next);
        }
        return { res: current };
    }
}

// Extracts a form's action and fields from the Company's page.
export function parseForm(html: string, actionContains: string): { action: string; fields: Record<string, string> } | undefined {
    const forms = html.match(/<form[\s\S]*?<\/form>/g) ?? [];
    const form = forms.find((f) => (f.match(/action="([^"]*)"/)?.[1] ?? "").includes(actionContains));
    if (!form) return undefined;
    const action = form.match(/action="([^"]*)"/)![1].replace(/&amp;/g, "&");
    const fields: Record<string, string> = {};
    for (const m of form.matchAll(/<input[^>]*name="([^"]+)"[^>]*value="([^"]*)"/g)) fields[m[1]] = m[2];
    return { action, fields };
}

// Marta's own browser: she signs in on the Company's page and approves scopes herself (4.2, 5.4).
export class MartaBrowser extends SimBrowser implements UserBrowser {
    private username: string;
    private password: string;
    // Scopes Marta unticks on the consent page; undefined approves everything requested.
    approve: ((requested: string[]) => string[]) | undefined;

    constructor(http: AgentHttp, username: string, password: string) {
        super(http);
        this.username = username;
        this.password = password;
    }

    // "App collegate" on the Company's account page: Marta disconnects a Personal Agent (5.5).
    async disconnect(settingsUrl: string, clientId: string): Promise<boolean> {
        const res = await this.request("POST", settingsUrl, { username: this.username, password: this.password, revoke: clientId });
        return res.status === 200;
    }

    async authorize(authorizationUrl: string, redirectUri: string): Promise<string> {
        const stop = (l: string) => l.startsWith(redirectUri);
        let { res, stoppedAt } = await this.follow(await this.request("GET", authorizationUrl), stop);
        for (let i = 0; i < 4 && !stoppedAt; i++) {
            const base = res.url;
            const login = parseForm(res.text, "/login");
            const confirm = parseForm(res.text, "/confirm");
            let next: AgentResponse;
            if (login) {
                next = await this.request("POST", new URL(login.action, base).href, { username: this.username, password: this.password });
            } else if (confirm) {
                const requested = [...res.text.matchAll(/name="scope" value="([^"]+)"/g)].map((m) => m[1]);
                const approved = this.approve ? this.approve(requested) : requested;
                const body = new URLSearchParams();
                for (const s of approved) body.append("scope", s);
                next = await this.request("POST", new URL(confirm.action, base).href, body);
            } else throw new Error(`unexpected sign-in page (HTTP ${res.status})`);
            ({ res, stoppedAt } = await this.follow(next, stop));
        }
        if (!stoppedAt) throw new Error("sign-in didn't return to the Personal Agent");
        return stoppedAt;
    }
}
