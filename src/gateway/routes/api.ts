// OpenAPI API (section 7). Signed-out operations are what a signed-out visitor could see on the
// website; every request carries the Session header, which is verified so that calls belong to the
// Session (5.3).
import type { FastifyInstance } from "fastify";
import { API_BASE, OPENAPI_PATH, scopeDescriptions } from "../documents.ts";
import { contextFrom, type CallContext, type ServicesPort } from "../services.ts";

export type Availability = { sku: string; size: string | null; locations: { id: string; name: string; type: string; quantity: number }[] };

// Same data for the OpenAPI operation and the MCP tool.
export async function availability(services: ServicesPort, sku: string, size: string | undefined, ctx: CallContext): Promise<Availability> {
    // The product must exist in this brand's catalog (404 otherwise).
    await services.call("catalog", "GET", `/products/${encodeURIComponent(sku)}`, ctx);
    const qs = size ? `?size=${encodeURIComponent(size)}` : "";
    return services.call<Availability>("inventory", "GET", `/availability/${encodeURIComponent(sku)}${qs}`, ctx);
}

export function apiRoutes(app: FastifyInstance): void {
    const { config, brand, services } = app.gatewayDeps;

    app.get(OPENAPI_PATH, async (_req, reply) => {
        reply.header("cache-control", "public, max-age=60");
        return openApiDocument();
    });

    app.get(`${API_BASE}/products`, async (req) => {
        const poppy = await app.requireSession(req);
        const q = String((req.query as { q?: string }).q ?? "");
        return services.call("catalog", "GET", `/products?q=${encodeURIComponent(q)}`, contextFrom(brand.id, poppy));
    });

    app.get(`${API_BASE}/products/:sku`, async (req) => {
        const poppy = await app.requireSession(req);
        const { sku } = req.params as { sku: string };
        return services.call("catalog", "GET", `/products/${encodeURIComponent(sku)}`, contextFrom(brand.id, poppy));
    });

    app.get(`${API_BASE}/products/:sku/availability`, async (req) => {
        const poppy = await app.requireSession(req);
        const { sku } = req.params as { sku: string };
        const size = (req.query as { size?: string }).size;
        return productAvailability(sku, size, contextFrom(brand.id, poppy));
    });

    const productAvailability = (sku: string, size: string | undefined, ctx: CallContext) => availability(services, sku, size, ctx);

    function openApiDocument() {
        const { scopes } = scopeDescriptions(config);
        const optionalAuth = [{}, { aurora: [] }];
        const sessionHeader = {
            name: "Poppy-Session",
            in: "header",
            required: true,
            description: "Session JWT (Personal Agent Protocol 5.2)",
            schema: { type: "string" },
        };
        const versionHeader = { name: "Poppy-Version", in: "header", required: true, schema: { type: "string", example: "1.0" } };
        const err = { description: "Errore", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } };
        return {
            openapi: "3.1.0",
            info: { title: `${brand.name} API`, version: "1.0.0", description: "API per Personal Agent" },
            servers: [{ url: `${brand.origin}${API_BASE}` }],
            components: {
                securitySchemes: {
                    aurora: {
                        type: "oauth2",
                        flows: {
                            authorizationCode: {
                                authorizationUrl: `${config.issuer}/auth`,
                                tokenUrl: `${config.issuer}/token`,
                                refreshUrl: `${config.issuer}/token`,
                                scopes,
                            },
                        },
                    },
                },
                schemas: {
                    Error: { type: "object", properties: { error: { type: "string" } }, required: ["error"] },
                    Product: {
                        type: "object",
                        properties: {
                            sku: { type: "string" },
                            name: { type: "string" },
                            category: { type: "string" },
                            price: { type: "object", properties: { amount: { type: "number" }, currency: { type: "string" } } },
                            sizes: { type: "array", items: { type: "string" } },
                            description: { type: "string" },
                        },
                    },
                    Availability: {
                        type: "object",
                        properties: {
                            sku: { type: "string" },
                            size: { type: ["string", "null"] },
                            locations: {
                                type: "array",
                                items: {
                                    type: "object",
                                    properties: {
                                        id: { type: "string" },
                                        name: { type: "string" },
                                        type: { type: "string", enum: ["warehouse", "store"] },
                                        quantity: { type: "integer" },
                                    },
                                },
                            },
                        },
                    },
                },
            },
            paths: {
                "/orders": {
                    get: {
                        operationId: "listOrders",
                        summary: "I miei ordini",
                        security: [{ aurora: ["orders:read"] }],
                        parameters: [sessionHeader, versionHeader],
                        responses: { "200": { description: "Ordini" }, "401": err, "403": err },
                    },
                },
                "/orders/{id}": {
                    get: {
                        operationId: "getOrder",
                        summary: "Dettaglio ordine",
                        security: [{ aurora: ["orders:read"] }],
                        parameters: [sessionHeader, versionHeader, { name: "id", in: "path", required: true, schema: { type: "string" } }],
                        responses: { "200": { description: "Ordine" }, "401": err, "403": err, "404": err },
                    },
                },
                "/orders/{id}/returns": {
                    post: {
                        operationId: "returnItem",
                        summary: "Rendere un articolo: reso, rimborso, etichetta e punti in un'unica richiesta",
                        security: [{ aurora: ["orders:read", "returns:create"] }],
                        parameters: [
                            sessionHeader,
                            versionHeader,
                            { name: "id", in: "path", required: true, schema: { type: "string" } },
                            { name: "Idempotency-Key", in: "header", required: true, schema: { type: "string" } },
                        ],
                        requestBody: {
                            required: true,
                            content: { "application/json": { schema: { type: "object", required: ["item_id"], properties: { item_id: { type: "string" }, reason: { type: "string" } } } } },
                        },
                        responses: { "201": { description: "Reso completato" }, "202": { description: "Reso aperto, rimborso in attesa" }, "401": err, "403": err, "404": err, "409": err, "422": err },
                    },
                },
                "/returns": {
                    get: {
                        operationId: "listReturns",
                        summary: "I miei resi",
                        security: [{ aurora: ["orders:read"] }],
                        parameters: [sessionHeader, versionHeader],
                        responses: { "200": { description: "Resi" }, "401": err, "403": err },
                    },
                },
                "/loyalty": {
                    get: {
                        operationId: "getLoyaltyPoints",
                        summary: "Saldo punti fedeltà",
                        security: [{ aurora: ["loyalty:read"] }],
                        parameters: [sessionHeader, versionHeader],
                        responses: { "200": { description: "Punti" }, "401": err, "403": err },
                    },
                },
                "/session": {
                    get: {
                        operationId: "getSession",
                        summary: "Stato della Session corrente",
                        security: optionalAuth,
                        parameters: [sessionHeader, versionHeader],
                        responses: { "200": { description: "Session" }, "400": err },
                    },
                },
                "/products": {
                    get: {
                        operationId: "searchProducts",
                        summary: "Cerca prodotti",
                        security: optionalAuth,
                        parameters: [sessionHeader, versionHeader, { name: "q", in: "query", schema: { type: "string" } }],
                        responses: {
                            "200": {
                                description: "Prodotti",
                                content: { "application/json": { schema: { type: "object", properties: { products: { type: "array", items: { $ref: "#/components/schemas/Product" } } } } } },
                            },
                            "400": err,
                        },
                    },
                },
                "/products/{sku}": {
                    get: {
                        operationId: "getProduct",
                        summary: "Dettaglio prodotto",
                        security: optionalAuth,
                        parameters: [sessionHeader, versionHeader, { name: "sku", in: "path", required: true, schema: { type: "string" } }],
                        responses: { "200": { description: "Prodotto", content: { "application/json": { schema: { $ref: "#/components/schemas/Product" } } } }, "404": err },
                    },
                },
                "/products/{sku}/availability": {
                    get: {
                        operationId: "getAvailability",
                        summary: "Disponibilità per taglia nel magazzino centrale e nei negozi",
                        security: optionalAuth,
                        parameters: [
                            sessionHeader,
                            versionHeader,
                            { name: "sku", in: "path", required: true, schema: { type: "string" } },
                            { name: "size", in: "query", schema: { type: "string" } },
                        ],
                        responses: { "200": { description: "Disponibilità", content: { "application/json": { schema: { $ref: "#/components/schemas/Availability" } } } }, "404": err },
                    },
                },
            },
        };
    }
}
