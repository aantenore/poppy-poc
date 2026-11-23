import { defineConfig } from "vitest/config";

// Unit tests by default; E2E=1 runs the scenario tests against the running stack (make up).
export default defineConfig({
    test: {
        include: process.env.E2E ? ["test/e2e/**/*.test.ts"] : ["test/**/*.test.ts"],
        exclude: process.env.E2E ? [] : ["test/e2e/**", "node_modules/**"],
        testTimeout: 60000,
        // Scenarios share one environment and reset it: run them one at a time.
        fileParallelism: !process.env.E2E,
    },
});
