// Fixed-window limiter. Exceeding it means HTTP 429 with Retry-After (spec 5.6).
export class RateLimiter {
    private windows = new Map<string, { start: number; count: number }>();
    private windowMs: number;
    private max: number;
    private now: () => number;

    constructor(windowSeconds: number, max: number, now: () => number = () => Date.now()) {
        this.windowMs = windowSeconds * 1000;
        this.max = max;
        this.now = now;
    }

    // Seconds to wait, or 0 when the request is allowed.
    hit(key: string): number {
        const t = this.now();
        const w = this.windows.get(key);
        if (!w || t - w.start >= this.windowMs) {
            this.windows.set(key, { start: t, count: 1 });
            return 0;
        }
        w.count += 1;
        if (w.count <= this.max) return 0;
        return Math.max(1, Math.ceil((w.start + this.windowMs - t) / 1000));
    }

    clear(): void {
        this.windows.clear();
    }
}
