// Cart and checkout (section 7). The cart belongs to the Poppy Session. Reading it needs no account;
// filling it needs Marta signed in with the light cart:write permission (reversible, no personal
// data), so login and permissions show early, before anything can be bought. The purchase needs the
// account (orders:create): the gateway reads the cart, charges the method saved on the account
// (simulated, no card data) and creates the order, all under one Idempotency-Key.
import type { FastifyInstance } from "fastify";
import { API_BASE } from "../documents.ts";
import { HttpError } from "../app.ts";
import { requireScopes } from "../scopes.ts";
import { contextFrom } from "../services.ts";
import { IdempotencyKeys } from "../idempotency.ts";
import { withImage } from "../images.ts";
import type { Brand } from "../../shared/config.ts";

export const CHECKOUT_SCOPES = ["orders:create"];
export const CART_SCOPES = ["cart:write"];
const MAX_QUANTITY = 10;

type Money = { amount: number; currency: string };
type CartItem = { sku: string; name: string; size: string; quantity: number; price: Money; image?: string };
type Cart = { items: CartItem[]; total: Money };
type Profile = { shippingAddress: string; paymentMethod: string };
type Product = { sku: string; name: string; price: Money; sizes: string[]; image?: string };

const cartView = (brand: Brand, c: Cart) => ({
    items: c.items.map((i) => withImage(brand, { sku: i.sku, name: i.name, size: i.size, quantity: i.quantity, price: i.price, image: i.image })),
    total: c.total,
});

export function cartRoutes(app: FastifyInstance): void {
    const { config, brand, services } = app.gatewayDeps;
    const keys = new IdempotencyKeys(config.orchestration.idempotencyKeySeconds);
    app.onReset(() => keys.clear());

    app.get(`${API_BASE}/cart`, async (req) => {
        const poppy = await app.requireSession(req);
        return cartView(brand, await services.call<Cart>("orders", "GET", "/cart", contextFrom(brand.id, poppy)));
    });

    // Name and price come from the catalog, never from the request.
    app.post(`${API_BASE}/cart/items`, async (req, reply) => {
        const poppy = await app.requireSession(req);
        requireScopes(poppy, CART_SCOPES);
        const body = req.body as { sku?: unknown; size?: unknown; quantity?: unknown } | undefined;
        const quantity = body?.quantity ?? 1;
        if (typeof body?.sku !== "string" || (body.size !== undefined && typeof body.size !== "string") || !Number.isInteger(quantity) || (quantity as number) < 1 || (quantity as number) > MAX_QUANTITY)
            throw new HttpError(400, { error: "invalid_request" });
        const ctx = contextFrom(brand.id, poppy);
        const product = await services.call<Product>("catalog", "GET", `/products/${encodeURIComponent(body.sku)}`, ctx);
        const size = (body.size as string | undefined) ?? (product.sizes.length === 1 ? product.sizes[0] : undefined);
        if (!size || !product.sizes.includes(size)) throw new HttpError(400, { error: "invalid_request", error_description: `size must be one of ${product.sizes.join(", ")}` });
        const cart = await services.call<Cart>("orders", "POST", "/cart/items", ctx, { sku: product.sku, name: product.name, size, quantity, price: product.price, ...(product.image ? { image: product.image } : {}) });
        return reply.code(201).send(cartView(brand, cart));
    });

    // What the purchase would be: cart, total, address and payment method saved on the account.
    app.get(`${API_BASE}/checkout`, async (req) => {
        const poppy = await app.requireSession(req);
        requireScopes(poppy, CHECKOUT_SCOPES);
        const ctx = contextFrom(brand.id, poppy);
        const cart = await services.call<Cart>("orders", "GET", "/cart", ctx);
        const profile = await services.call<Profile>("orders", "GET", "/checkout-profile", ctx);
        return { ...cartView(brand, cart), shipping_address: profile.shippingAddress, payment_method: profile.paymentMethod };
    });

    app.post(`${API_BASE}/checkout`, async (req, reply) => {
        const poppy = await app.requireSession(req);
        requireScopes(poppy, CHECKOUT_SCOPES);
        const key = req.headers["idempotency-key"];
        const ctx = contextFrom(brand.id, poppy);
        const accountId = poppy.token!.accountId;
        const result = await keys.run(`${accountId}`, typeof key === "string" ? key : undefined, req.body ?? {}, async () => {
            const cart = await services.call<Cart>("orders", "GET", "/cart", ctx);
            if (!cart.items.length) throw new HttpError(409, { error: "cart_empty", error_description: "the cart is empty" });
            const profile = await services.call<Profile>("orders", "GET", "/checkout-profile", ctx);
            const ref = `${accountId}:${key}`;
            const charge = await services.call<{ chargeId: string; amount: number; currency: string; simulated: boolean }>("payments", "POST", "/charges", ctx, {
                amount: cart.total.amount,
                currency: cart.total.currency,
                idempotencyKey: `${ref}:charge`,
            });
            const order = await services.call<{ orderId: string; placedAt: string; status: string }>("orders", "POST", "/orders", ctx, {
                items: cart.items,
                shippingAddress: profile.shippingAddress,
                paymentMethod: profile.paymentMethod,
                chargeId: charge.chargeId,
                idempotencyKey: `${ref}:order`,
            });
            await services.call("orders", "DELETE", "/cart", ctx);
            return {
                status: 201,
                body: {
                    order_id: order.orderId,
                    placed_at: order.placedAt,
                    status: order.status,
                    ...cartView(brand, cart),
                    shipping_address: profile.shippingAddress,
                    payment: { charge_id: charge.chargeId, method: profile.paymentMethod, simulated: charge.simulated },
                },
            };
        });
        if (result.replayed) reply.header("idempotent-replayed", "true");
        return reply.code(result.status).send(result.body);
    });
}
