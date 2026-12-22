import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
    cleanupTestEnv,
    createLegacyTestClient,
    createModernTestClient,
    createTestClientServer,
    setupTestEnv,
} from "../test-utils.js";

describe("protocol revisions", () => {
    beforeEach(() => {
        setupTestEnv();
    });

    afterEach(() => {
        cleanupTestEnv();
    });

    it("negotiates the revision this vitest project tests", async () => {
        const { client, cleanup } = await createTestClientServer();

        try {
            expect(client.getNegotiatedProtocolVersion()).toBe(
                process.env.TEST_PROTOCOL_VERSION,
            );
        } finally {
            await cleanup();
        }
    });

    it("lists the same tools on both revisions", async () => {
        const modern = await createModernTestClient();
        const legacy = await createLegacyTestClient();

        try {
            const { tools } = await modern.client.listTools();
            expect(tools).toEqual((await legacy.client.listTools()).tools);
        } finally {
            await modern.cleanup();
            await legacy.cleanup();
        }
    });
});
