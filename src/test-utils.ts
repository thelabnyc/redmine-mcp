import {
    Client,
    type ClientExtension,
    InMemoryTransport,
    StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import {
    type ServerExtension,
    createMcpHandler,
} from "@modelcontextprotocol/server";
import { type Mock, vi } from "vitest";

import type {
    GetIssueResult,
    RedmineCurrentUser,
    RedmineCustomFieldDefinition,
    RedmineIssue,
    RedmineIssueStatusDetail,
    RedmineIssueSummary,
    RedmineMembership,
    RedminePriorityDetail,
    RedmineProjectSummary,
    RedmineTimeEntry,
    RedmineTrackerDetail,
} from "./redmine.js";
import { createServer } from "./server.js";

// Mock fetch globally
type FetchStub = (input: string, init?: RequestInit) => Promise<unknown>;

export const mockFetch: Mock<FetchStub> = vi.fn<FetchStub>();
vi.stubGlobal("fetch", mockFetch);

// Type definitions for test results
export interface TextContent {
    type: "text";
    text: string;
}

export interface ToolResult {
    isError?: boolean;
    content: Array<TextContent | { type: string }>;
}

// Type for parsing request body in tests
export interface IssueRequestBody {
    issue: {
        subject?: string;
        description?: string;
        status_id?: number;
        priority_id?: number;
        assigned_to_id?: number;
        tracker_id?: number;
        parent_issue_id?: number;
        fixed_version_id?: number;
        category_id?: number;
        start_date?: string;
        due_date?: string;
        done_ratio?: number;
        estimated_hours?: number;
        notes?: string;
        private_notes?: boolean;
        tags?: string;
        custom_fields?: Array<{ id: number; value: string | string[] }>;
    };
}

export interface CreateIssueRequestBody {
    issue: {
        project_id: string | number;
        subject: string;
        description?: string;
        status_id?: number;
        priority_id?: number;
        assigned_to_id?: number;
        tracker_id?: number;
        parent_issue_id?: number;
        fixed_version_id?: number;
        category_id?: number;
        start_date?: string;
        due_date?: string;
        done_ratio?: number;
        estimated_hours?: number;
        is_private?: boolean;
        watcher_user_ids?: number[];
        custom_fields?: Array<{ id: number; value: string | string[] }>;
    };
}

export interface TimeEntryRequestBody {
    time_entry: {
        issue_id: number;
        hours: number;
        activity_id?: number;
        comments?: string;
        spent_on?: string;
    };
}

export const MODERN_PROTOCOL_VERSION = "2026-07-28";

/**
 * Helper to create a client connected over the 2025-era protocol, the only one
 * a linked in-memory pair speaks
 */
export async function createLegacyTestClient(
    serverExtensions: readonly ServerExtension[] = [],
) {
    const server = createServer(undefined, serverExtensions);
    const client = new Client({
        name: "test-client",
        version: "1.0.0",
    });

    const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();

    await Promise.all([
        server.connect(serverTransport),
        client.connect(clientTransport),
    ]);

    return { client, cleanup: () => client.close() };
}

/**
 * Helper to create a client connected in-process over protocol 2026-07-28
 */
export async function createModernTestClient(
    serverExtensions: readonly ServerExtension[] = [],
    clientExtensions: readonly ClientExtension[] = [],
) {
    const handler = createMcpHandler(() =>
        createServer(undefined, serverExtensions),
    );
    const client = new Client(
        { name: "test-client", version: "1.0.0" },
        {
            versionNegotiation: { mode: { pin: MODERN_PROTOCOL_VERSION } },
            extensions: clientExtensions,
        },
    );

    await client.connect(
        new StreamableHTTPClientTransport(new URL("http://test.local/mcp"), {
            fetch: (url, init) => handler.fetch(new Request(url, init)),
        }),
    );

    return {
        client,
        cleanup: async () => {
            await client.close();
            await handler.close();
        },
    };
}

/**
 * Helper to create a connected client for testing. Each vitest project runs the
 * tool tests on one protocol, chosen by TEST_PROTOCOL_VERSION.
 */
export function createTestClientServer() {
    return process.env.TEST_PROTOCOL_VERSION === MODERN_PROTOCOL_VERSION
        ? createModernTestClient()
        : createLegacyTestClient();
}

export function getTextContent(result: ToolResult): string {
    const textContent = result.content.find(
        (c): c is TextContent => c.type === "text",
    );
    if (!textContent) {
        throw new Error("No text content found");
    }
    return textContent.text;
}

export function parseIssueResult(result: ToolResult): GetIssueResult {
    const text = getTextContent(result);
    return JSON.parse(text) as GetIssueResult;
}

export function parseMembershipsResult(result: ToolResult): {
    memberships: RedmineMembership[];
    total_count: number;
} {
    const text = getTextContent(result);
    return JSON.parse(text) as {
        memberships: RedmineMembership[];
        total_count: number;
    };
}

export interface UpdateIssueResult {
    issue?: RedmineIssue;
    issue_error?: string;
    journalPagination?: GetIssueResult["journalPagination"];
    time_entry?: RedmineTimeEntry;
    time_entry_error?: string;
    remove_tags_not_found?: string[];
    tags_error?: string;
}

export function parseUpdateResult(result: ToolResult): UpdateIssueResult {
    return JSON.parse(getTextContent(result)) as UpdateIssueResult;
}

export function parseIssueStatusesResult(
    result: ToolResult,
): RedmineIssueStatusDetail[] {
    const text = getTextContent(result);
    return JSON.parse(text) as RedmineIssueStatusDetail[];
}

export function parseCurrentUserResult(result: ToolResult): RedmineCurrentUser {
    const text = getTextContent(result);
    return JSON.parse(text) as RedmineCurrentUser;
}

export function parseMyIssuesResult(result: ToolResult): {
    issues: RedmineIssueSummary[];
    total_count: number;
    offset: number;
    limit: number;
} {
    const text = getTextContent(result);
    return JSON.parse(text) as {
        issues: RedmineIssueSummary[];
        total_count: number;
        offset: number;
        limit: number;
    };
}

export function parseProjectsResult(result: ToolResult): {
    projects: RedmineProjectSummary[];
    total_count: number;
    offset: number;
    limit: number;
} {
    const text = getTextContent(result);
    return JSON.parse(text) as {
        projects: RedmineProjectSummary[];
        total_count: number;
        offset: number;
        limit: number;
    };
}

export function parseCreateResult(result: ToolResult): GetIssueResult {
    const text = getTextContent(result);
    return JSON.parse(text) as GetIssueResult;
}

export function parseTrackersResult(
    result: ToolResult,
): RedmineTrackerDetail[] {
    const text = getTextContent(result);
    return JSON.parse(text) as RedmineTrackerDetail[];
}

export function parsePrioritiesResult(
    result: ToolResult,
): RedminePriorityDetail[] {
    const text = getTextContent(result);
    return JSON.parse(text) as RedminePriorityDetail[];
}

export function parseCustomFieldsResult(
    result: ToolResult,
): RedmineCustomFieldDefinition[] {
    const text = getTextContent(result);
    return JSON.parse(text) as RedmineCustomFieldDefinition[];
}

/**
 * Setup environment for tests - call in beforeEach
 */
export function setupTestEnv() {
    mockFetch.mockReset();
    process.env.REDMINE_URL = "https://test.redmine.com";
    process.env.REDMINE_API_KEY = "test-api-key";
}

/**
 * Cleanup environment after tests - call in afterEach
 */
export function cleanupTestEnv() {
    delete process.env.REDMINE_URL;
    delete process.env.REDMINE_API_KEY;
    delete process.env.REDMINE_MCP_FILE_ROOT;
    delete process.env.REDMINE_MCP_MAX_UPLOAD_BYTES;
}
