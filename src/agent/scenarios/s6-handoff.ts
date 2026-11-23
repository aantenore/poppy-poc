// S6 Da agente a persona: handoff in the same conversation (8.7, 8.8, 8.9).
import { ConversationClient } from "../conversation-client.ts";
import { connect } from "./common.ts";
import type { Scenario } from "./types.ts";

export const s6: Scenario = {
    id: "S6",
    title: "Da agente a persona",
    priority: "SHOULD",
    summary: "Chat con l'assistente, richiesta di operatore: responder passa da agent a human nella stessa conversazione.",
    async run(ctx) {
        const c = await connect(ctx, ctx.agent);
        const endpoint = c.company.document.agent.protocols.find((p: { type: string }) => p.type === "poppy").endpoint;
        const chat = new ConversationClient(c.session, endpoint);
        await chat.start("La giacca Stormline taglia M è disponibile nei negozi?");
        await chat.readUntil();
        const first = chat.seen.find((e) => e.type === "message" && e.message?.role === "company");
        ctx.check("Risponde l'assistente della Company", chat.state.responder === "agent" && first?.message?.author.type === "agent", first?.message?.text ?? "nessuna risposta");

        await chat.action("handoff");
        await chat.readUntil((x) => x.state.responder === "human");
        const states = chat.seen.filter((e) => e.type === "state");
        const pending = states.some((e) => e.handoff === "pending" && e.responder === "agent");
        const joined = states.some((e) => e.handoff === "none" && e.responder === "human");
        const operator = chat.seen.find((e) => e.type === "message" && e.message?.author.type === "human" && e.message.role === "company");
        ctx.check(
            "Passaggio a persona: handoff pending, poi responder human",
            pending && joined && operator !== undefined,
            `stati: ${states.map((e) => `${e.handoff}/${e.responder}`).join(" → ")}; ${operator?.message?.author.name ?? "?"}: ${operator?.message?.text ?? ""}`,
        );

        // 8.8: the User's own words are sent with author.type human.
        await chat.send("Posso provarla in negozio a Milano sabato?", { author: "human" });
        const fresh = await chat.readUntil();
        const reply = fresh.find((e) => e.type === "message" && e.message?.role === "company");
        ctx.check("Risponde l'operatore, come persona", reply?.message?.author.type === "human", reply?.message?.text ?? "nessuna risposta");

        await chat.action("close");
        await chat.readUntil((x) => x.state.closed);
        ctx.check("Conversazione chiusa con stato coerente", chat.state.closed && chat.state.handoff === "none" && !chat.state.working, JSON.stringify(chat.state));
    },
};
