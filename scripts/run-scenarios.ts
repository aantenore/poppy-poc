// Runs scenarios through the agents' control API and prints a short report.
const control = process.env.CONTROL_URL ?? "http://localhost:8088";
const wanted = process.argv.slice(2);
const list = (await (await fetch(`${control}/api/scenarios`)).json()) as { id: string; title: string }[];
let failed = 0;
for (const s of list.filter((x) => wanted.length === 0 || wanted.includes(x.id))) {
    const r = (await (await fetch(`${control}/api/scenarios/${s.id}/run`, { method: "POST" })).json()) as {
        status: string;
        steps: { ok: boolean; title: string; detail: string }[];
    };
    if (r.status !== "ok") failed++;
    console.log(`${r.status === "ok" ? "OK  " : "FAIL"} ${s.id} ${s.title}`);
    for (const step of r.steps) console.log(`     ${step.ok ? "✓" : "✗"} ${step.title} — ${step.detail}`);
}
process.exit(failed ? 1 : 0);
