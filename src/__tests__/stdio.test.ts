import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
    Client,
    type VersionNegotiationMode,
} from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { describe, expect, it } from "vitest";

import { MODERN_PROTOCOL_VERSION } from "../test-utils.js";

const cliPath = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));

describe("built CLI over stdio", () => {
    it.each<{ mode: VersionNegotiationMode; version: string }>([
        { mode: "legacy", version: "2025-11-25" },
        {
            mode: { pin: MODERN_PROTOCOL_VERSION },
            version: MODERN_PROTOCOL_VERSION,
        },
    ])("serves protocol $version", async ({ mode, version }) => {
        const client = new Client(
            { name: "test-client", version: "1.0.0" },
            { versionNegotiation: { mode } },
        );

        try {
            await client.connect(
                new StdioClientTransport({
                    command: process.execPath,
                    args: [cliPath],
                    env: {
                        REDMINE_URL: "https://test.redmine.com",
                        REDMINE_API_KEY: "test-api-key",
                    },
                }),
            );
            const { tools } = await client.listTools();

            expect(client.getNegotiatedProtocolVersion()).toBe(version);
            expect(tools.map((tool) => tool.name)).toContain("get-issue");
        } finally {
            await client.close();
        }
    });

    it("exits at startup when the configuration is missing", () => {
        const { status, stderr } = spawnSync(process.execPath, [cliPath], {
            env: {},
            encoding: "utf8",
        });

        expect(status).toBe(1);
        expect(stderr).toContain(
            "REDMINE_URL environment variable is required",
        );
    });

    it("logs SDK errors after startup to stderr", () => {
        const { stdout, stderr } = spawnSync(process.execPath, [cliPath], {
            env: {
                REDMINE_URL: "https://test.redmine.com",
                REDMINE_API_KEY: "test-api-key",
            },
            input: '{"jsonrpc":"2.0","id":1,"result":{}}\n',
            encoding: "utf8",
            timeout: 5000,
        });

        expect(stdout).toBe("");
        expect(stderr).toContain("Redmine MCP server error:");
    });
});
