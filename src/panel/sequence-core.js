// Sequence diagram, pure part: turns the panel's call records, audit events and chat lines into
// "beats" (one arrow between two columns) using the phrase map in sequence-script.json, and decides
// which columns are on screen. No DOM here, so the same module runs in the browser and in the tests.

const MAX_TEXT = 140;
// Company events tied to a call sit at start + n × STEP; the reply never comes before them.
const ATTACH_STEP_MS = 0.0001;
const MIN_REPLY_MS = 0.01;

export function clip(text, max = MAX_TEXT) {
    const s = String(text ?? "").replace(/\s+/g, " ").trim();
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

// Replaces {name} with vars[name]; unknown names become an empty string.
export function interpolate(template, vars) {
    return String(template ?? "").replace(/\{(\w+)\}/g, (_, k) => (vars[k] === undefined || vars[k] === null ? "" : String(vars[k])));
}

// Inserts a beat keeping the not-yet-played part of the queue ordered by time.
export function insertBeat(queue, beat, fromIndex = 0) {
    let i = queue.length;
    while (i > fromIndex && queue[i - 1].t > beat.t) i--;
    queue.splice(i, 0, beat);
    return i;
}

function get(obj, path) {
    return path.split(".").reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), obj);
}

const scopeList = (v) => (Array.isArray(v) ? v : typeof v === "string" ? v.split(/\s+/) : []).filter(Boolean);

export function createSequence(script) {
    // Rows grouped into one expandable line (discovery, internal calls) only when the script asks.
    const groupOf = (name) => (name && script.groupRows ? { group: name } : {});
    const aliases = script.aliases.map((a) => ({ re: new RegExp(a.match, "i"), id: a.id }));
    const cast = new Map(script.cast.map((c) => [c.id, c]));
    const labels = (v) => scopeList(v).map((s) => script.scopes[s] ?? s);
    const joinLabels = (v) => {
        const l = labels(v);
        return l.length > 1 ? `${l.slice(0, -1).join(", ")} e ${l[l.length - 1]}` : (l[0] ?? "");
    };

    // Persona, Agente AI or Sistema, and for agents whose they are: one vocabulary for every view.
    function actor(id) {
        const c = cast.get(id);
        if (!c) return undefined;
        const kind = script.kinds?.[c.kind];
        return { id, name: c.name, title: c.title ?? c.name, sub: c.sub ?? "", kind: c.kind, kindLabel: kind?.label ?? c.kind, tag: c.owner ? `${kind?.label ?? c.kind} ${c.owner}` : (kind?.label ?? c.kind), icon: c.icon, zone: c.zone };
    }

    // Crossing between Marta's side (or another site) and the shop's border is the Poppy protocol;
    // anything that stays inside Aurora is an internal service call; Marta and her assistant chat.
    function channelOf(b) {
        if (b.ref?.kind === "chat") return "chat";
        if (b.from === b.to) return "none";
        const outside = (id) => ["marta", "outside"].includes(cast.get(id)?.zone);
        return outside(b.from) || outside(b.to) ? "poppy" : "service";
    }
    const tag = (beats) => {
        for (const b of beats) b.channel = channelOf(b);
        return beats;
    };

    function characterFor(label) {
        if (!label) return undefined;
        return aliases.find((a) => a.re.test(label))?.id;
    }

    // Values a phrase can use. Only descriptive data: credentials are never read here.
    function callVars(call, from, to) {
        const u = new URL(call.url);
        const body = call.responseBody && typeof call.responseBody === "object" ? call.responseBody : {};
        const req = call.requestBody && typeof call.requestBody === "object" ? call.requestBody : {};
        const www = call.responseHeaders?.["www-authenticate"] ?? "";
        const scope = www.match(/scope="([^"]+)"/)?.[1] ?? (typeof body.scope === "string" && call.status >= 400 ? body.scope : "");
        const events = Array.isArray(body.events) ? body.events : [];
        const company = events.filter((e) => e.type === "message" && e.message?.role === "company");
        const human = company.find((e) => e.message.author?.type === "human");
        const agent = company.find((e) => e.message.author?.type !== "human");
        const auth = events.find((e) => e.type === "authorization");
        const pending = events.some((e) => e.type === "state" && e.handoff === "pending");
        const companyText = agent ? clip(agent.message.text) : "";
        const v = {
            method: call.method,
            path: u.pathname,
            status: call.status,
            error: typeof body.error === "string" ? body.error : call.status === "error" ? "timeout" : "",
            fromName: cast.get(from)?.name ?? "",
            toName: cast.get(to)?.name ?? "",
            scope,
            scopeLabel: joinLabels(scope),
            size: u.searchParams.get("size") ?? "",
            order: u.pathname.match(/\/orders\/([^/]+)/)?.[1] ?? "",
            tool: typeof req.params?.name === "string" ? req.params.name : "",
            task: clip(req.task ?? "", 60),
            msg: clip(req.message?.text ?? ""),
            reqScopeLabels: joinLabels(req.scope),
            confirmScopeLabels: joinLabels(req.scope),
            grantedScopeLabels: joinLabels(body.scope),
            companyText,
            humanText: human ? clip(human.message.text) : "",
            authScope: auth?.scope ?? "",
            authScopeLabel: joinLabels(auth?.scope),
            pending: pending ? "si" : "",
        };
        v.chatReply = companyText ? `«${companyText}»` : (script.texts?.chatReceived ?? "");
        return v;
    }

    function statusMatches(want, status) {
        if (want === undefined) return true;
        const ok = status !== "error" && status < 400;
        if (want === "ok") return ok;
        if (want === "ko") return !ok;
        return want === status;
    }

    function callRuleFor(call, from, to, vars) {
        for (const r of script.calls) {
            const w = r.when ?? {};
            if (w.method && w.method !== call.method) continue;
            if (w.path && !new RegExp(w.path).test(vars.path)) continue;
            if (w.from && w.from !== from) continue;
            if (w.to && w.to !== to) continue;
            if (!statusMatches(w.status, call.status)) continue;
            if (w.error && !new RegExp(w.error).test(vars.error)) continue;
            if (w.has && !w.has.every((k) => vars[k])) continue;
            if (w.fields && !Object.entries(w.fields).every(([k, re]) => get(call, k) !== undefined && new RegExp(re).test(String(get(call, k))))) continue;
            return r;
        }
        return script.callFallback;
    }

    function outcomeFor(ok, error, vars, override) {
        if (override) return { ok: override.ok, reason: interpolate(override.reason ?? "", vars) };
        if (ok) return { ok: true, reason: "" };
        const tpl = script.reasons[error] ?? script.reasons.default;
        return { ok: false, reason: interpolate(tpl, vars) };
    }

    function badgeFor(call, rule) {
        if (rule.badge) return rule.badge;
        const kind = script.credentialByActor?.[call.actor];
        if (kind) return script.credentials[kind];
        const c = call.credentials ?? {};
        if (c.accessToken) return script.credentials.accessToken;
        if (c.sessionJwt) return script.credentials.sessionJwt;
        if (c.clientAssertion) return script.credentials.clientAssertion;
        return script.credentials.none;
    }

    // One call: a request beat (at the start) and a reply beat (when the response came back).
    function beatsForCall(call) {
        let from = characterFor(call.actor);
        let to = characterFor(call.target);
        if (!from || !to) return [];
        const pre = callVars(call, from, to);
        const rule = callRuleFor(call, from, to, pre);
        if (rule.skip) return [];
        if (rule.to) to = rule.to;
        const vars = { ...pre, toName: cast.get(to)?.name ?? pre.toName };
        const t = Date.parse(call.at);
        const ok = call.status !== "error" && call.status < 400;
        const ref = { kind: "call", data: call };
        const replyFrom = rule.replyFrom ?? to;
        const outcome = outcomeFor(ok, vars.error, vars, rule.outcome);
        const reply = clip(interpolate(rule.reply, vars)) || (outcome.ok ? "Ok." : outcome.reason);
        const group = groupOf(rule.group);
        return [
            { t, kind: "request", from, to, text: clip(interpolate(rule.say, vars)), badge: badgeFor(call, rule), ref, ...group },
            { t: t + Math.max(MIN_REPLY_MS, call.durationMs ?? 0), kind: "reply", from: replyFrom, to: from, text: reply, outcome, outcomeOn: to, ref, ...group },
        ];
    }

    function auditRuleFor(e) {
        for (const r of script.audit) {
            const w = r.when ?? {};
            if (!r.self && !e.target) continue; // a department talking to itself is not a conversation
            if (w.action && !new RegExp(w.action).test(e.action ?? "")) continue;
            if (w.outcome && !new RegExp(w.outcome).test(e.outcome ?? "")) continue;
            if (w.target && !new RegExp(w.target).test(e.target ?? "")) continue;
            if (w.detail && !new RegExp(w.detail).test(e.detail ?? "")) continue;
            return r;
        }
        return undefined;
    }

    // What the Company recorded: internal calls between the gateway and the services, and
    // decisions worth showing (rejections, blocks). Everything else stays in the audit table.
    function beatsForAudit(e) {
        const rule = auditRuleFor(e);
        if (!rule) return [];
        const from = rule.from ?? characterFor(e.component);
        if (!from) return [];
        const vars = { detail: clip(e.detail ?? "", 60), fromName: cast.get(from)?.name ?? "" };
        const t = Date.parse(e.at);
        const ref = { kind: "audit", data: e };
        const say = clip(interpolate(rule.say, vars));
        if (rule.self) {
            const outcome = rule.outcome ? outcomeFor(rule.outcome.ok, "", vars, rule.outcome) : undefined;
            return [{ t, kind: "thought", from, to: from, text: say, outcome, outcomeOn: outcome ? from : undefined, standalone: Boolean(rule.standalone), ref, ...groupOf(rule.group) }];
        }
        const to = characterFor(e.target);
        if (!to) return [];
        vars.toName = cast.get(to)?.name ?? "";
        const outcome = outcomeFor(e.outcome === "ok", e.outcome === "error" ? "timeout" : "default", vars, rule.outcome);
        // Internal calls of one request read as a single expandable row ("Coordina i servizi interni · 12 chiamate").
        const group = groupOf(rule.group ?? "internal");
        return [
            { t: t - 1, kind: "request", from, to, text: say, badge: script.credentials.internal, ref, ...group },
            { t, kind: "reply", from: to, to: from, text: clip(interpolate(rule.reply ?? "", vars)) || (outcome.ok ? "Ok." : outcome.reason), outcome, outcomeOn: to, ref, ...group },
        ];
    }

    // A line of the chat turn: Marta's message, the final answer, or a pause (the Aurora login
    // hands Marta the consent card; the assistant asks her to confirm). Not a protocol call.
    function beatsForChat(item) {
        const agent = characterFor(item.agent);
        const line = script.chatLines?.[item.type];
        if (!agent || !line) return [];
        const who = (r) => (r === "agent" ? agent : r);
        const vars = { text: item.text, agentName: cast.get(agent)?.name ?? item.agent, scopeLabels: joinLabels(item.scopes) };
        const pause = item.type === "consent" || item.type === "confirm";
        return [
            {
                t: Date.parse(item.at),
                kind: "request",
                from: who(line.from),
                to: who(line.to),
                text: clip(interpolate(line.text, vars)),
                badge: script.credentials.chat,
                standalone: true,
                turnId: item.turnId,
                final: item.type !== "user",
                chatType: item.type,
                ...(pause ? { outcome: { ok: true, reason: item.type === "consent" ? "scheda di consenso" : "conferma richiesta" }, outcomeOn: "marta" } : {}),
                ...(item.type === "stopped" ? { outcome: { ok: false, reason: "agente fermato" }, outcomeOn: who(line.from) } : {}),
                ref: { kind: "chat", data: item },
            },
        ];
    }

    return {
        characterFor,
        actor,
        channelOf,
        beatsForCall: (call) => tag(beatsForCall(call)),
        beatsForAudit: (e) => tag(beatsForAudit(e)),
        beatsForChat: (item) => tag(beatsForChat(item)),
        cast: script.cast,
    };
}

// Clocks of different processes differ by a few milliseconds, so time alone can put an internal
// call after the reply that depends on it. The timeline ties each Company event to the Personal
// Agent call that caused it and keeps it between that call's request and reply:
// - by request id: the gateway labels internal calls with the Session JWT's jti;
// - otherwise by time window and same sid (or same receiving character when there is no sid).
// Events can reach the panel before their call: they wait, placed by time, until it arrives.
const WINDOW_BEFORE_MS = 10;
const WINDOW_AFTER_MS = 30;
const MAX_EVENTS = 200;

export function createTimeline(seq) {
    const queue = [];
    const spans = [];
    const events = []; // Company events: { beats, requestId, sid, from, t, span }
    let played = 0; // beats before this index are drawn already and never move

    const place = (b) => insertBeat(queue, b, played);
    const movable = (ev) => ev.beats.every((b) => queue.indexOf(b) >= played);
    const distance = (s, t) => (t < s.start ? s.start - t : t > s.end ? t - s.end : 0);

    function spanFor(ev) {
        let best;
        for (const s of spans) {
            // A replayed Session JWT repeats a jti: the closest call with it wins.
            if (ev.requestId) {
                if (s.jti !== ev.requestId) continue;
            } else {
                if (ev.t < s.start - WINDOW_BEFORE_MS || ev.t > s.end + WINDOW_AFTER_MS) continue;
                if (ev.sid ? ev.sid !== s.sid : ev.from !== s.to) continue;
            }
            const d = distance(s, ev.t);
            if (!best || d < best.d || (d === best.d && s.start > best.s.start)) best = { s, d };
        }
        return best?.s;
    }

    function settle(ev) {
        const span = spanFor(ev);
        if (!span || span === ev.span) return;
        for (const b of ev.beats) {
            const i = queue.indexOf(b);
            if (i >= 0) queue.splice(i, 1);
            b.t = span.start + ++span.n * ATTACH_STEP_MS; // after the request, before the reply
            if (span.via) {
                // The gateway acted for the chat assistant: show the assistant doing it.
                for (const k of ["from", "to", "outcomeOn"]) if (b[k] === span.to) b[k] = span.via;
            }
            place(b);
        }
        ev.span = span;
    }

    return {
        queue,
        setPlayed(i) {
            played = i;
        },
        addCall(call) {
            const beats = seq.beatsForCall(call);
            beats.forEach(place);
            if (!beats.length) return beats;
            const start = Date.parse(call.at);
            const claims = call.credentials?.sessionJwt?.claims ?? {};
            const to = seq.characterFor(call.target);
            spans.push({ jti: claims.jti, sid: claims.sid, to, via: beats[0].to !== to ? beats[0].to : undefined, start, end: start + (call.durationMs ?? 0), n: 0 });
            const span = spans[spans.length - 1];
            for (const ev of events) if ((!ev.span || (ev.requestId && ev.requestId === span.jti)) && movable(ev)) settle(ev);
            return beats;
        },
        addChat(item) {
            const beats = seq.beatsForChat(item);
            beats.forEach(place);
            return beats;
        },
        addAudit(event) {
            const beats = seq.beatsForAudit(event);
            if (!beats.length) return beats;
            beats.forEach(place);
            if (beats[0].standalone) return beats; // a decision of its own (an administrator's), not part of a call
            const ev = { beats, requestId: event.requestId, sid: event.sid, from: seq.characterFor(event.component), t: Date.parse(event.at), span: undefined };
            settle(ev);
            events.push(ev);
            if (events.length > MAX_EVENTS) events.shift();
            return beats;
        },
    };
}

// ---- pace and rows ---------------------------------------------------------------------------

const isSeparatorBeat = (b) => b.ref?.kind === "chat" && b.chatType === "user";

// How long a beat stays on screen. The longer the turn, the shorter each of its beats (down to
// minHoldMs), so a turn reads in about turnBudgetMs whatever its length; beats folded into a group
// row only flash by. `beats` is the length of the turn being played (see turnLength).
export function paceFor(beat, beats, pace, folded = false) {
    if (folded) return { travel: 0, hold: pace.minHoldMs };
    const hold = isSeparatorBeat(beat) ? pace.separatorMs : beat.kind === "thought" ? pace.thoughtMs : beat.kind === "reply" ? pace.replyHoldMs : pace.holdMs;
    const travel = beat.kind === "thought" || isSeparatorBeat(beat) ? 0 : pace.travelMs;
    const budget = pace.hurry ? pace.hurryBudgetMs : pace.turnBudgetMs;
    const full = travel + hold;
    if (beats * full <= budget) return { travel, hold };
    const scale = budget / (beats * full);
    return { travel: Math.round(travel * scale), hold: Math.max(pace.minHoldMs, Math.round(hold * scale)) };
}

// The turn being played: from its first beat (after the previous turn's final line) to the last
// beat queued so far. Its length sets the pace of every beat in it.
export function turnLength(p, queue) {
    let start = Math.min(p.i, queue.length);
    while (start > 0 && !queue[start - 1].final) start--;
    return Math.max(1, queue.length - start);
}

// Where the diagram stands: drawn so far, total, whether it is moving.
export function progress(p, queue) {
    const drawn = Math.min(queue.length, p.i + (p.current ? 1 : 0));
    return { drawn, total: queue.length, behind: queue.length - drawn, playing: p.playing };
}

// Draws every beat up to `until` at once ("Salta alla fine", back from a hidden tab). The same
// start/arrive/end events as advancePlayer, so the chat sees every step and the final line.
export function skipPlayer(p, queue, until = queue.length) {
    const events = [];
    if (p.current) {
        events.push({ type: "end", index: p.i, beat: p.current });
        p.current = null;
        p.i++;
    }
    for (; p.i < Math.min(until, queue.length); p.i++) {
        const beat = queue[p.i];
        events.push({ type: "start", index: p.i, beat }, { type: "arrive", index: p.i, beat }, { type: "end", index: p.i, beat });
    }
    return events;
}

// More than one whole turn still to play: catch up to the start of the last one.
export function catchUpTarget(p, queue) {
    const finals = [];
    for (let i = p.i + (p.current ? 1 : 0); i < queue.length; i++) if (queue[i].final) finals.push(i);
    return finals.length >= 2 ? finals[finals.length - 2] + 1 : null;
}

// Rows on screen from the beats drawn. A run of consecutive beats of the same group (discovery,
// the internal calls of one request) is one row, "Scopre il negozio · 5 chiamate"; open, its beats follow
// it. Ungrouped beats are rows of their own.
export function layoutRows(queue, shown, open = new Set()) {
    const rows = [];
    let run = null;
    for (const index of shown) {
        const b = queue[index];
        if (!b?.group) {
            run = null;
            rows.push({ type: "beat", index });
            continue;
        }
        if (!run || run.group !== b.group) {
            run = { type: "group", group: b.group, key: `${b.group}:${index}`, indexes: [] };
            rows.push(run);
        }
        run.indexes.push(index);
        if (open.has(run.key)) rows.push({ type: "beat", index, key: run.key });
    }
    return rows;
}

// ---- columns -------------------------------------------------------------------------------

// The columns on screen, left to right. Fixed ones always; of a choice (Demo Agent or Agente B, one
// gateway or the other) the selected one and any other that took part; optional ones (the
// imitator) only once they take part. A group (the internal services) is one column, or, expanded,
// one column per member that took part.
export function visibleColumns(script, { selected = {}, seen = new Set(), expanded = new Set() } = {}) {
    const out = [];
    for (const c of script.columns) {
        if (c.id) {
            if (!c.optional || seen.has(c.id)) out.push({ id: c.id });
        } else if (c.choice) {
            const pick = selected[c.selected] ?? c.choice[0];
            for (const id of c.choice) if (id === pick || seen.has(id)) out.push({ id });
        } else if (c.group) {
            const members = c.members.filter((m) => seen.has(m));
            if (expanded.has(c.group) && members.length) for (const id of members) out.push({ id, group: c.group });
            else out.push({ id: c.group, group: c.group, collapsed: true, name: c.name, sub: c.sub, icon: c.icon, members: c.members });
        }
    }
    return out;
}

// The column a character is drawn in: its own, or its group's while the group is collapsed.
export function displayColumn(script, columns, id) {
    if (columns.some((c) => c.id === id)) return id;
    return script.columns.find((c) => c.group && c.members.includes(id))?.group ?? id;
}

// ---- shared by the diagram and the chat ----------------------------------------------------

// "Who → who" as every view prints it. A system checks; only people and agents think.
export function beatLabel(beat, nameOf, kindOf = () => undefined) {
    const from = nameOf(beat.from) ?? beat.from;
    const to = nameOf(beat.to) ?? beat.to;
    if (beat.kind !== "thought") return `${from} → ${to}`;
    return kindOf(beat.from) === "system" ? `${from} registra` : `${from} pensa`;
}

// The one clock the diagram and the chat follow. A beat starts, its arrow is drawn (travel), it
// stays current (hold), it ends. Pause, step and speed act here, so the chat keeps the same pace.
export function createPlayer() {
    return { i: 0, current: null, elapsed: 0, arrived: false, playing: true, step: false, speed: 1 };
}

export function advancePlayer(p, queue, dt, timing) {
    const events = [];
    if (!p.playing && !p.step) return events;
    if (!p.current && p.i < queue.length) {
        p.current = queue[p.i];
        p.elapsed = 0;
        p.arrived = false;
        events.push({ type: "start", index: p.i, beat: p.current });
    }
    const b = p.current;
    if (!b) {
        if (p.step) {
            p.step = false;
            p.playing = false;
            events.push({ type: "paused" });
        }
        return events;
    }
    p.elapsed += dt * p.speed;
    const travel = timing.travel(b);
    if (!p.arrived && p.elapsed >= travel) {
        p.arrived = true;
        events.push({ type: "arrive", index: p.i, beat: b });
    }
    if (p.elapsed >= travel + timing.hold(b)) {
        events.push({ type: "end", index: p.i, beat: b });
        p.current = null;
        p.i++;
        if (p.step) {
            p.step = false;
            p.playing = false;
            events.push({ type: "paused" });
        }
    }
    return events;
}

// Keeps the chat in step with the diagram: a protocol step shows when its beat starts; the turn's
// answer (or card) shows when the turn's final beat starts, whichever of beat and HTTP reply comes
// first. In instant mode the answer shows as soon as the reply arrives.
export function createChatPacer() {
    const replies = new Map(); // turnId → reply waiting for its beat
    const started = new Set(); // turnIds whose final beat started before the reply arrived
    const shown = new Set();
    let instant = false;
    const show = (turnId, reply) => {
        if (shown.has(turnId)) return [];
        shown.add(turnId);
        replies.delete(turnId);
        started.delete(turnId);
        return [{ type: "final", turnId, reply }];
    };
    return {
        get instant() {
            return instant;
        },
        setInstant(v) {
            instant = Boolean(v);
            // Switching to instant releases what was waiting.
            return instant ? [...replies].flatMap(([id, r]) => show(id, r)) : [];
        },
        onReply(turnId, reply) {
            if (instant || started.has(turnId)) return show(turnId, reply);
            replies.set(turnId, reply);
            return [];
        },
        onBeatStart(beat, index) {
            if (beat.ref?.kind === "chat") {
                if (!beat.final) return [];
                if (replies.has(beat.turnId)) return show(beat.turnId, replies.get(beat.turnId));
                if (!shown.has(beat.turnId)) started.add(beat.turnId);
                return [];
            }
            return instant ? [] : [{ type: "step", beat, index }];
        },
        // The final beat never came (stream lost): show the answer anyway.
        flush(turnId) {
            return replies.has(turnId) ? show(turnId, replies.get(turnId)) : [];
        },
        waiting(turnId) {
            return replies.has(turnId);
        },
    };
}
