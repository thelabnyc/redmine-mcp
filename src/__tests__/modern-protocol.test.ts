import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
    type IssueRequestBody,
    MODERN_PROTOCOL_VERSION,
    type ToolResult,
    cleanupTestEnv,
    createModernTestClient,
    createTestClientServer,
    getTextContent,
    mockFetch,
    parseIssueResult,
    parseMyIssuesResult,
    parseUpdateResult,
    setupTestEnv,
} from "../test-utils.js";

const issue = {
    id: 123,
    project: { id: 1, name: "Project A" },
    tracker: { id: 1, name: "Bug" },
    status: { id: 1, name: "New" },
    priority: { id: 2, name: "Normal" },
    author: { id: 1, name: "John Doe" },
    subject: "First issue",
    created_on: "2024-01-15T10:00:00Z",
    updated_on: "2024-01-20T14:30:00Z",
};

function mockJson(body: object) {
    mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve(body),
    });
}

describe("protocol 2026-07-28", () => {
    let client: Awaited<ReturnType<typeof createModernTestClient>>["client"];
    let cleanup: () => Promise<void>;

    beforeEach(async () => {
        setupTestEnv();
        ({ client, cleanup } = await createModernTestClient());
    });

    afterEach(async () => {
        await cleanup();
        cleanupTestEnv();
    });

    it("lists the same tools as the older protocol", async () => {
        const older = await createTestClientServer();

        try {
            const { tools } = await client.listTools();

            expect(client.getNegotiatedProtocolVersion()).toBe(
                MODERN_PROTOCOL_VERSION,
            );
            expect(older.client.getProtocolEra()).toBe("legacy");
            expect(tools).toEqual((await older.client.listTools()).tools);
        } finally {
            await older.cleanup();
        }
    });

    it("gets an issue", async () => {
        mockJson({ issue: { ...issue, journals: [] } });

        const result = (await client.callTool({
            name: "get-issue",
            arguments: { issueId: "#123" },
        })) as ToolResult;

        expect(result.isError).toBeFalsy();
        expect(parseIssueResult(result).issue.subject).toBe("First issue");
    });

    it("lists issues with a filter", async () => {
        mockJson({ issues: [issue], total_count: 1, offset: 0, limit: 25 });

        const result = (await client.callTool({
            name: "list-issues",
            arguments: { projectId: "project-a" },
        })) as ToolResult;

        expect(result.isError).toBeFalsy();
        expect(parseMyIssuesResult(result).issues).toHaveLength(1);
        expect(mockFetch.mock.calls[0][0]).toBe(
            "https://test.redmine.com/issues.json?project_id=project-a",
        );
    });

    it("updates an issue", async () => {
        mockJson({});
        mockJson({
            issue: {
                ...issue,
                status: { id: 2, name: "In Progress" },
                journals: [],
            },
        });

        const result = (await client.callTool({
            name: "update-issue",
            arguments: { issueId: "123", statusId: 2 },
        })) as ToolResult;

        expect(result.isError).toBeFalsy();
        expect(parseUpdateResult(result).issue.status.name).toBe("In Progress");
        const [, init] = mockFetch.mock.calls[0];
        expect(init?.method).toBe("PUT");
        const body = JSON.parse(init?.body as string) as IssueRequestBody;
        expect(body.issue.status_id).toBe(2);
    });

    it("returns a Redmine error as a tool error", async () => {
        mockFetch.mockResolvedValueOnce({
            ok: false,
            status: 401,
            statusText: "Unauthorized",
        });

        const result = (await client.callTool({
            name: "whoami",
            arguments: {},
        })) as ToolResult;

        expect(result.isError).toBe(true);
        expect(getTextContent(result)).toContain("401");
    });
});
