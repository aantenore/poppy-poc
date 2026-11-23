// Runs a scenario through the agents' control API, as the panel does.
export const CONTROL = process.env.CONTROL_URL ?? "http://localhost:8088";

export type RunResult = {
    id: string;
    status: "ok" | "failed";
    error?: string;
    steps: { title: string; ok: boolean; detail: string }[];
    calls: { status: number | "error"; url: string; credentials: Record<string, unknown> }[];
};

export async function runScenario(id: string): Promise<RunResult> {
    const res = await fetch(`${CONTROL}/api/scenarios/${id}/run`, { method: "POST" });
    if (!res.ok) throw new Error(`run ${id}: HTTP ${res.status}`);
    return (await res.json()) as RunResult;
}

export function failedSteps(r: RunResult): string {
    return r.steps.filter((s) => !s.ok).map((s) => `${s.title}: ${s.detail}`).join("\n") + (r.error ? `\n${r.error}` : "");
}
