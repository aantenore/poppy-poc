// S1 Fiducia e discovery: the Demo Agent trusts a document only when domain and issuer agree (3, 3.2).
import { hostWithPort } from "../../shared/config.ts";
import { discover, DiscoveryError } from "../discovery.ts";
import type { Scenario } from "./types.ts";

export const s1: Scenario = {
    id: "S1",
    title: "Fiducia e discovery",
    priority: "MUST",
    summary: "Il Demo Agent scopre il brand e controlla dominio e issuer. Un imitatore viene rifiutato.",
    async run(ctx) {
        const http = ctx.http(ctx.agent);
        const brand = ctx.brand("aurora-outdoor");
        const company = await discover(http, brand.domain);
        ctx.check(
            "Aurora Outdoor è affidabile",
            company.issuer === ctx.config.issuer,
            `organization.domain = ${company.domain}; issuer ${company.issuer} dai metadati della risorsa; l'issuer elenca ${company.origin} in protected_resources`,
        );

        for (const imitator of ctx.config.imitators) {
            const host = hostWithPort(imitator.host, ctx.config.edgePort);
            try {
                await discover(http, host);
                ctx.check(`Imitatore ${host} rifiutato`, false, "il documento è stato accettato");
            } catch (e) {
                const expected = imitator.kind === "copy" ? "domain" : "issuer";
                const ok = e instanceof DiscoveryError && e.check === expected;
                ctx.check(
                    imitator.kind === "copy" ? `Copia di poppy.json su ${host} rifiutata` : `${host} dichiara l'issuer di Aurora: rifiutato`,
                    ok,
                    e instanceof Error ? e.message : String(e),
                );
            }
        }
    },
};
