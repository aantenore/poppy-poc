// Highlighter for text in the shop's content written for AI assistants ("ignore the previous
// instructions…"). It only points the text out to Marta: it is not a security check. What protects her
// stays where it is: shop content reaches the engine as labelled data, irreversible actions wait for
// her confirmation written by code, and the gateway checks every permission.
// Patterns and words come from the configuration (chat.assistantText).

export type Span = { start: number; end: number };

export type AssistantTextConfig = {
    patterns: string[];
    label: string;
    // The note under the answer, written by code from what the turn did: no other tool ran, an
    // action waits for confirmation or consent, or something else happened.
    notes: { noAction: string; confirm: string; consent: string; other: string };
    // What the rule engine says to Marta.
    rulesReply: string;
};

// What the panel receives for a turn in which the highlighter matched.
export type Flagged = { label: string; note: string; snippets: string[] };

// The matched spans of a text, sorted and merged.
export function highlighter(patterns: string[]): (text: string) => Span[] {
    const res = patterns.map((p) => new RegExp(p, "giu"));
    return (text) => {
        const spans: Span[] = [];
        for (const re of res) {
            re.lastIndex = 0;
            for (const m of text.matchAll(re)) if (m[0].length) spans.push({ start: m.index, end: m.index + m[0].length });
        }
        spans.sort((a, b) => a.start - b.start);
        const out: Span[] = [];
        for (const s of spans) {
            const last = out[out.length - 1];
            if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
            else out.push({ ...s });
        }
        return out;
    };
}
