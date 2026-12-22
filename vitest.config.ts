import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        globalSetup: "./vitest.global-setup.ts",
        projects: [
            {
                test: {
                    name: "2025-11-25",
                    include: ["src/**/*.test.ts"],
                    env: { TEST_PROTOCOL_VERSION: "2025-11-25" },
                },
            },
            {
                test: {
                    name: "2026-07-28",
                    include: [
                        "src/tools/**/*.test.ts",
                        "src/__tests__/protocol.test.ts",
                    ],
                    env: { TEST_PROTOCOL_VERSION: "2026-07-28" },
                },
            },
        ],
    },
});
