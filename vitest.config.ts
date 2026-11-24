import { defineConfig } from "vitest/config";

// Unit tests by default; E2E=1 runs the four demo paths against the running stack (make up).
export default defineConfig({
    test: {
        include: process.env.E2E ? ["test/e2e/**/*.test.ts"] : ["test/**/*.test.ts"],
        exclude: process.env.E2E ? [] : ["test/e2e/**", "node_modules/**"],
        testTimeout: 60000,
        // The e2e paths share one environment and build on each other: run them in order.
        fileParallelism: !process.env.E2E,
    },
});
