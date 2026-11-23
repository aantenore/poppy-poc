// Fetching metadata a Personal Agent names (client metadata, jwks_uri).
// Spec 3 ("Redirects and addresses") and 5.3 step 1: HTTPS only, no redirects, and no loopback,
// private or link-local addresses unless the host is allowed on purpose by configuration.
// Size and time limits follow the guides ("Fetching metadata safely").
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";

export type FetchPolicy = {
    timeoutMs: number;
    maxBytes: number;
    allowPrivateHosts: string[];
};

export type FetchedJson = { body: unknown; maxAgeSeconds: number | undefined };

export class FetchError extends Error {}

const nonPublic = new BlockList();
for (const [net, prefix] of [
    ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
    ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3],
] as const) nonPublic.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [["::1", 128], ["::", 128], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const)
    nonPublic.addSubnet(net, prefix, "ipv6");

export function isNonPublicAddress(address: string): boolean {
    const v4mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (v4mapped) return nonPublic.check(v4mapped[1], "ipv4");
    const family = isIP(address);
    if (family === 0) return true;
    return nonPublic.check(address, family === 4 ? "ipv4" : "ipv6");
}

export function hostAllowedPrivate(host: string, patterns: string[]): boolean {
    const h = host.toLowerCase();
    return patterns.some((p) => (p.startsWith("*.") ? h.endsWith(p.slice(1)) : h === p));
}

export async function fetchJson(url: string, policy: FetchPolicy): Promise<FetchedJson> {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        throw new FetchError("not a URL");
    }
    if (parsed.protocol !== "https:") throw new FetchError("not an HTTPS URL");
    if (parsed.username || parsed.password) throw new FetchError("URL with credentials");
    const allowPrivate = hostAllowedPrivate(parsed.hostname, policy.allowPrivateHosts);

    // Checked at connection time, so the resolved address is the one used.
    const guardedLookup = (hostname: string, options: object, cb: (...args: unknown[]) => void) =>
        dnsLookup(hostname, { ...options, all: true }, (error, addresses: LookupAddress[]) => {
            if (error) return cb(error);
            const usable = allowPrivate ? addresses : addresses.filter((a) => !isNonPublicAddress(a.address));
            if (usable.length === 0) return cb(new FetchError("address not allowed"));
            if ((options as { all?: boolean }).all) return cb(null, usable);
            cb(null, usable[0].address, usable[0].family);
        });

    return new Promise<FetchedJson>((resolve, reject) => {
        const req = request(
            parsed,
            {
                method: "GET",
                headers: { accept: "application/json" },
                lookup: guardedLookup as never,
                timeout: policy.timeoutMs,
            },
            (res) => {
                const status = res.statusCode ?? 0;
                if (status >= 300 && status < 400) {
                    res.resume();
                    return reject(new FetchError("redirects are not followed"));
                }
                if (status !== 200) {
                    res.resume();
                    return reject(new FetchError(`HTTP ${status}`));
                }
                const chunks: Buffer[] = [];
                let size = 0;
                res.on("data", (c: Buffer) => {
                    size += c.length;
                    if (size > policy.maxBytes) {
                        req.destroy(new FetchError("response too large"));
                        return;
                    }
                    chunks.push(c);
                });
                res.on("end", () => {
                    try {
                        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
                        resolve({ body, maxAgeSeconds: maxAge(res.headers["cache-control"]) });
                    } catch {
                        reject(new FetchError("invalid JSON"));
                    }
                });
                res.on("error", reject);
            },
        );
        req.on("timeout", () => req.destroy(new FetchError("timeout")));
        req.on("error", (e) => reject(e instanceof FetchError ? e : new FetchError(e.message)));
        req.end();
    });
}

function maxAge(header: string | undefined): number | undefined {
    if (!header) return undefined;
    if (/no-store|no-cache/i.test(header)) return 0;
    const m = header.match(/max-age=(\d+)/i);
    return m ? Number(m[1]) : undefined;
}

export type RawResponse = { status: number; headers: Record<string, string>; text: string; url: string };

// A single HTTP request with the same address policy, no automatic redirects and a size limit.
// Used by the Personal Agent for every request it sends to a Company.
export async function httpRequest(
    url: string,
    init: { method?: string; headers?: Record<string, string>; body?: string },
    policy: FetchPolicy,
): Promise<RawResponse> {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") throw new FetchError("not an HTTPS URL");
    const allowPrivate = hostAllowedPrivate(parsed.hostname, policy.allowPrivateHosts);
    const guardedLookup = (hostname: string, options: object, cb: (...args: unknown[]) => void) =>
        dnsLookup(hostname, { ...options, all: true }, (error, addresses: LookupAddress[]) => {
            if (error) return cb(error);
            const usable = allowPrivate ? addresses : addresses.filter((a) => !isNonPublicAddress(a.address));
            if (usable.length === 0) return cb(new FetchError("address not allowed"));
            if ((options as { all?: boolean }).all) return cb(null, usable);
            cb(null, usable[0].address, usable[0].family);
        });
    return new Promise<RawResponse>((resolve, reject) => {
        const req = request(
            parsed,
            { method: init.method ?? "GET", headers: init.headers, lookup: guardedLookup as never, timeout: policy.timeoutMs },
            (res) => {
                const chunks: Buffer[] = [];
                let size = 0;
                res.on("data", (c: Buffer) => {
                    size += c.length;
                    if (size > policy.maxBytes) return req.destroy(new FetchError("response too large"));
                    chunks.push(c);
                });
                res.on("end", () => {
                    const headers: Record<string, string> = {};
                    for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(", ") : v;
                    resolve({ status: res.statusCode ?? 0, headers, text: Buffer.concat(chunks).toString("utf8"), url });
                });
                res.on("error", reject);
            },
        );
        req.on("timeout", () => req.destroy(new FetchError("timeout")));
        req.on("error", (e) => reject(e instanceof FetchError ? e : new FetchError(e.message)));
        if (init.body !== undefined) req.write(init.body);
        req.end();
    });
}
