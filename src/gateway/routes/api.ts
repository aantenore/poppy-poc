// OpenAPI API (section 7). Signed-out operations are what a signed-out visitor could see on the
// website; every request carries the Session header, which is verified so that calls belong to the
// Session (5.3).
import type { FastifyInstance } from "fastify";
import { API_BASE, OPENAPI_PATH, scopeDescriptions } from "../documents.ts";
import { contextFrom, type CallContext, type ServicesPort } from "../services.ts";
import { withImage } from "../images.ts";
import type { Brand } from "../../shared/config.ts";

// The same functions behind the OpenAPI operations and the MCP tools: same data on both channels.
export async function searchProducts(services: ServicesPort, brand: Brand, q: string, ctx: CallContext): Promise<{ products: unknown[] }> {
    const res = await services.call<{ products: { image?: unknown }[] }>("catalog", "GET", `/products?q=${encodeURIComponent(q)}`, ctx);
    return { products: res.products.map((p) => withImage(brand, p)) };
}

export async function availability(services: ServicesPort, sku: string, size: string | undefined, ctx: CallContext): Promise<unknown> {
    // The product must exist in this brand's catalog (404 otherwise).
    await services.call("catalog", "GET", `/products/${encodeURIComponent(sku)}`, ctx);
    const qs = size ? `?size=${encodeURIComponent(size)}` : "";
    return services.call("inventory", "GET", `/availability/${encodeURIComponent(sku)}${qs}`, ctx);
}

export function apiRoutes(app: FastifyInstance): void {
    const { config, brand, services } = app.gatewayDeps;

    app.get(OPENAPI_PATH, async (_req, reply) => {
        reply.header("cache-control", "public, max-age=60");
        return openApiDocument();
    });

    app.get(`${API_BASE}/products`, async (req) => {
        const poppy = await app.requireSession(req);
        return searchProducts(services, brand, String((req.query as { q?: string }).q ?? ""), contextFrom(brand.id, poppy));
    });

    app.get(`${API_BASE}/products/:sku`, async (req) => {
        const poppy = await app.requireSession(req);
        const { sku } = req.params as { sku: string };
        return withImage(brand, await services.call<{ image?: unknown }>("catalog", "GET", `/products/${encodeURIComponent(sku)}`, contextFrom(brand.id, poppy)));
    });

    app.get(`${API_BASE}/products/:sku/availability`, async (req) => {
        const poppy = await app.requireSession(req);
        const { sku } = req.params as { sku: string };
        return availability(services, sku, (req.query as { size?: string }).size, contextFrom(brand.id, poppy));
    });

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
                            image: { type: "string", format: "uri", description: "Foto del prodotto, sul dominio del negozio" },
                        },
                    },
                    Money: { type: "object", properties: { amount: { type: "number" }, currency: { type: "string" } }, required: ["amount", "currency"] },
                    Cart: {
                        type: "object",
                        description: "Carrello della Session corrente (anche senza accesso)",
                        properties: {
                            items: {
                                type: "array",
                                items: {
                                    type: "object",
                                    properties: { sku: { type: "string" }, name: { type: "string" }, size: { type: "string" }, quantity: { type: "integer" }, price: { $ref: "#/components/schemas/Money" } },
                                },
                            },
                            total: { $ref: "#/components/schemas/Money" },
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
                        summary: "Rendere un articolo: reso, rimborso, rientro in magazzino ed etichetta in un'unica richiesta",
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
                        responses: { "201": { description: "Reso aperto: rimborso emesso, etichetta pronta, in attesa del ritiro (awaiting_pickup)" }, "202": { description: "Reso aperto, rimborso in attesa" }, "401": err, "403": err, "404": err, "409": err, "422": err },
                    },
                },
                "/cart": {
                    get: {
                        operationId: "getCart",
                        summary: "Il carrello della Session: articoli e totale, anche senza accesso",
                        security: optionalAuth,
                        parameters: [sessionHeader, versionHeader],
                        responses: { "200": { description: "Carrello", content: { "application/json": { schema: { $ref: "#/components/schemas/Cart" } } } }, "400": err },
                    },
                },
                "/cart/items": {
                    post: {
                        operationId: "addToCart",
                        summary: "Aggiungere un prodotto al carrello della Session, anche senza accesso",
                        security: optionalAuth,
                        parameters: [sessionHeader, versionHeader],
                        requestBody: {
                            required: true,
                            content: {
                                "application/json": {
                                    schema: { type: "object", required: ["sku"], properties: { sku: { type: "string" }, size: { type: "string", description: "Obbligatoria se il prodotto ha più taglie" }, quantity: { type: "integer", minimum: 1, maximum: 10, default: 1 } } },
                                },
                            },
                        },
                        responses: { "201": { description: "Carrello aggiornato", content: { "application/json": { schema: { $ref: "#/components/schemas/Cart" } } } }, "400": err, "404": err },
                    },
                },
                "/checkout": {
                    get: {
                        operationId: "previewCheckout",
                        summary: "Riepilogo dell'acquisto: carrello, totale, indirizzo e metodo di pagamento salvati sull'account",
                        security: [{ aurora: ["orders:create"] }],
                        parameters: [sessionHeader, versionHeader],
                        responses: { "200": { description: "Riepilogo" }, "401": err, "403": err },
                    },
                    post: {
                        operationId: "checkout",
                        summary: "Acquistare il carrello con indirizzo e metodo di pagamento salvati: crea un ordine (pagamento simulato)",
                        security: [{ aurora: ["orders:create"] }],
                        parameters: [sessionHeader, versionHeader, { name: "Idempotency-Key", in: "header", required: true, schema: { type: "string" } }],
                        responses: { "201": { description: "Ordine creato" }, "400": err, "401": err, "403": err, "409": err, "422": err },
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
