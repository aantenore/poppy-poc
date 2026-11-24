// Return orchestration: one request from the Personal Agent, coordinated across orders, returns,
// payments, inventory, loyalty and shipping. Every step carries an idempotency key derived from the
// request's, so a retry (by the Personal Agent or after a timeout here) never repeats a refund.
import { setTimeout as sleep } from "node:timers/promises";
import type { AppConfig } from "../shared/config.ts";
import type { AuditPort } from "../shared/audit.ts";
import { HttpError } from "./app.ts";
import type { CallContext, ServicesPort } from "./services.ts";

type Item = { itemId: string; sku: string; name: string; size: string; quantity: number; price: { amount: number; currency: string }; status: string; loyaltyPoints: number; warehouse: string };
type Order = { orderId: string; items: Item[] };

export type ReturnResult = {
    return_id: string;
    status: "completed" | "refund_pending";
    order_id: string;
    item: { item_id: string; name: string; size: string };
    refund?: { refund_id: string; amount: number; currency: string; attempts: number };
    label?: { label_id: string; carrier: string; tracking_code: string; url: string };
    loyalty?: { adjustment_id: string; balance: number };
    restocked: boolean;
};

export class ReturnOrchestrator {
    private services: ServicesPort;
    private config: AppConfig;
    private audit: AuditPort;
    private origin: string;

    constructor(services: ServicesPort, config: AppConfig, audit: AuditPort, origin: string) {
        this.services = services;
        this.config = config;
        this.audit = audit;
        this.origin = origin;
    }

    async returnItem(ctx: CallContext, req: { orderId: string; itemId: string; reason: string }, key: string): Promise<ReturnResult> {
        const s = this.services;
        const order = await s.call<Order>("orders", "GET", `/orders/${encodeURIComponent(req.orderId)}`, ctx);
        const item = order.items.find((i) => i.itemId === req.itemId);
        if (!item) throw new HttpError(404, { error: "not_found", error_description: "item not in order" });

        const ret = await s.call<{ returnId: string }>("returns", "POST", "/returns", ctx, {
            orderId: req.orderId, itemId: req.itemId, reason: req.reason, idempotencyKey: `${key}:return`,
        });
        await s.call("orders", "POST", `/orders/${encodeURIComponent(req.orderId)}/items/${encodeURIComponent(req.itemId)}/return`, ctx, { returnId: ret.returnId });

        // Refund with retries on timeout; the same key means the PSP refunds at most once.
        const amount = item.price.amount * item.quantity;
        let refund: { refundId: string; amount: number; currency: string } | undefined;
        let attempts = 0;
        for (; attempts < this.config.orchestration.refundAttempts && !refund; ) {
            attempts++;
            try {
                refund = await s.call("payments", "POST", "/refunds", ctx, {
                    orderId: req.orderId, returnId: ret.returnId, amount, currency: item.price.currency, idempotencyKey: `${key}:refund`,
                });
            } catch (e) {
                this.audit.emit({ action: "orchestration.refund.retry", outcome: "error", sid: ctx.sid, clientId: ctx.clientId, requestId: ctx.requestId, accountId: ctx.accountId, target: "payments", detail: `tentativo ${attempts}: ${(e as Error).name === "TimeoutError" ? "timeout" : (e as Error).message}` });
                await sleep(this.config.orchestration.retryBackoffMs);
            }
        }
        if (!refund) {
            // Compensation: the return stays open as refund_pending; a later retry with the same
            // Idempotency-Key resumes it without a second refund.
            await s.call("returns", "PATCH", `/returns/${ret.returnId}`, ctx, { status: "refund_pending" });
            this.audit.emit({ action: "orchestration.compensate", outcome: "error", sid: ctx.sid, clientId: ctx.clientId, accountId: ctx.accountId, detail: "rimborso non confermato: reso in attesa" });
            return { return_id: ret.returnId, status: "refund_pending", order_id: req.orderId, item: { item_id: item.itemId, name: item.name, size: item.size }, restocked: false };
        }

        await s.call("inventory", "POST", "/restock", ctx, { sku: item.sku, size: item.size, location: item.warehouse, quantity: item.quantity, idempotencyKey: `${key}:restock` });
        const adj = await s.call<{ adjustmentId: string; balance: number }>("loyalty", "POST", "/adjust", ctx, {
            orderId: req.orderId, returnId: ret.returnId, points: -Math.abs(item.loyaltyPoints), idempotencyKey: `${key}:loyalty`,
        });
        const label = await s.call<{ labelId: string; carrier: string; trackingCode: string; url: string }>("shipping", "POST", "/labels", ctx, { returnId: ret.returnId, idempotencyKey: `${key}:label` });
        await s.call("returns", "PATCH", `/returns/${ret.returnId}`, ctx, {
            status: "completed", refundId: refund.refundId, labelId: label.labelId, loyaltyAdjustmentId: adj.adjustmentId, restocked: true,
        });
        return {
            return_id: ret.returnId,
            status: "completed",
            order_id: req.orderId,
            item: { item_id: item.itemId, name: item.name, size: item.size },
            refund: { refund_id: refund.refundId, amount: refund.amount, currency: refund.currency, attempts },
            label: { label_id: label.labelId, carrier: label.carrier, tracking_code: label.trackingCode, url: `${this.origin}${label.url}` },
            loyalty: { adjustment_id: adj.adjustmentId, balance: adj.balance },
            restocked: true,
        };
    }
}
