// contact-center: fake human desk. Handoffs need a valid service token but no scope.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { PUBLIC_ROUTE, ServiceError, type RouteDeps } from "./kit.ts";
import { parseBody, requireAdmin } from "./util.ts";

type Operator = { id: string; name: string };
type Handoff = { handoffId: string; conversationId: string; operator: Operator };

const HandoffBody = z.object({ conversationId: z.string().min(1) });
const MessageBody = z.object({ text: z.string().min(1) });
const AvailabilityBody = z.object({ available: z.boolean() });

export function contactCenterRoutes(app: FastifyInstance, deps: RouteDeps): () => void {
    const { operators, joinAfterMs } = deps.config.contactCenter;
    let available = deps.config.contactCenter.available;
    let handoffs: Handoff[] = [];
    const reset = () => {
        available = deps.config.contactCenter.available;
        handoffs = [];
    };

    app.post("/handoffs", async (req) => {
        const { conversationId } = parseBody(HandoffBody, req.body);
        if (!available || operators.length === 0) return { available: false, reason: "no_operator_available" };
        let h = handoffs.find((x) => x.conversationId === conversationId);
        if (!h) {
            h = { handoffId: `HND-${handoffs.length + 1}`, conversationId, operator: operators[handoffs.length % operators.length] };
            handoffs.push(h);
        }
        return { handoffId: h.handoffId, operator: h.operator, joinAfterMs };
    });

    app.post("/handoffs/:id/messages", async (req) => {
        const h = handoffs.find((x) => x.handoffId === (req.params as { id: string }).id);
        if (!h) throw new ServiceError(404, "not_found", "handoff not found");
        const { text } = parseBody(MessageBody, req.body);
        const quoted = text.length > 80 ? `${text.slice(0, 80)}...` : text;
        return {
            reply: {
                text: `Ciao, sono ${h.operator.name}. Ho letto il tuo messaggio ("${quoted}"). Controllo subito e ti rispondo qui in chat. Mi confermi il numero dell'ordine?`,
                author: { type: "human", id: h.operator.id, name: h.operator.name },
            },
        };
    });

    app.post("/__availability", { config: PUBLIC_ROUTE }, async (req) => {
        requireAdmin(req, deps.adminToken);
        available = parseBody(AvailabilityBody, req.body).available;
        return { available };
    });
    return reset;
}
