import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
    type IssueRequestBody,
    type TimeEntryRequestBody,
    type ToolResult,
    cleanupTestEnv,
    createTestClientServer,
    getTextContent,
    mockFetch,
    parseUpdateResult,
    setupTestEnv,
} from "../../test-utils.js";

// Sample Redmine API responses
const sampleIssueResponse = {
    issue: {
        id: 12345,
        project: { id: 1, name: "Test Project" },
        tracker: { id: 1, name: "Bug" },
        status: { id: 1, name: "New" },
        priority: { id: 2, name: "Normal" },
        author: { id: 1, name: "John Doe" },
        assigned_to: { id: 2, name: "Jane Smith" },
        subject: "Test issue subject",
        description: "This is a test issue description",
        start_date: "2024-01-15",
        due_date: "2024-01-30",
        done_ratio: 50,
        estimated_hours: 8,
        created_on: "2024-01-15T10:00:00Z",
        updated_on: "2024-01-20T14:30:00Z",
        journals: [
            {
                id: 1,
                user: { id: 1, name: "John Doe" },
                notes: "Added initial description",
                created_on: "2024-01-15T10:30:00Z",
                details: [],
            },
            {
                id: 2,
                user: { id: 2, name: "Jane Smith" },
                notes: "Working on this now",
                created_on: "2024-01-16T09:00:00Z",
                details: [
                    {
                        property: "attr",
                        name: "status_id",
                        old_value: "1",
                        new_value: "2",
                    },
                ],
            },
        ],
    },
};

// Sample time entry activities response
const sampleActivitiesResponse = {
    time_entry_activities: [
        { id: 1, name: "Design", is_default: false },
        { id: 2, name: "Development", is_default: true },
        { id: 3, name: "Testing", is_default: false },
    ],
};

// Sample time entry response
const sampleTimeEntryResponse = {
    time_entry: {
        id: 100,
        project: { id: 1, name: "Test Project" },
        issue: { id: 12345 },
        user: { id: 1, name: "John Doe" },
        activity: { id: 2, name: "Development" },
        hours: 1.5,
        comments: "Worked on bug fix",
        spent_on: "2024-01-20",
        created_on: "2024-01-20T15:00:00Z",
        updated_on: "2024-01-20T15:00:00Z",
    },
};

// Sample updated issue response (same structure, different values)
const sampleUpdatedIssueResponse = {
    issue: {
        ...sampleIssueResponse.issue,
        status: { id: 2, name: "In Progress" },
        assigned_to: { id: 3, name: "Bob Wilson" },
        done_ratio: 75,
        updated_on: "2024-01-21T10:00:00Z",
        journals: [
            ...sampleIssueResponse.issue.journals,
            {
                id: 3,
                user: { id: 1, name: "John Doe" },
                notes: "Updated status and assignment",
                created_on: "2024-01-21T10:00:00Z",
                details: [
                    {
                        property: "attr",
                        name: "status_id",
                        old_value: "1",
                        new_value: "2",
                    },
                    {
                        property: "attr",
                        name: "assigned_to_id",
                        old_value: "2",
                        new_value: "3",
                    },
                ],
            },
        ],
    },
};

describe("update-issue tool", () => {
    beforeEach(() => {
        setupTestEnv();
    });

    afterEach(() => {
        cleanupTestEnv();
    });

    it("updates a single field", async () => {
        // First call: PUT to update, Second call: GET to fetch updated issue
        mockFetch
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: () => Promise.resolve({}),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: () => Promise.resolve(sampleUpdatedIssueResponse),
            });

        const { client, cleanup } = await createTestClientServer();

        try {
            const result = (await client.callTool({
                name: "update-issue",
                arguments: {
                    issueId: "12345",
                    subject: "Updated subject",
                },
            })) as ToolResult;

            // Verify PUT was called
            expect(mockFetch).toHaveBeenCalledTimes(2);
            const [putUrl, putOptions] = mockFetch.mock.calls[0] as [
                string,
                RequestInit,
            ];
            expect(putUrl).toBe("https://test.redmine.com/issues/12345.json");
            expect(putOptions.method).toBe("PUT");

            const body = JSON.parse(
                putOptions.body as string,
            ) as IssueRequestBody;
            expect(body.issue.subject).toBe("Updated subject");

            // Verify response
            expect(result.isError).toBeFalsy();
            const data = parseUpdateResult(result);
            expect(data.issue).toBeDefined();
        } finally {
            await cleanup();
        }
    });

    describe("tags", () => {
        const okResponse = (body: unknown) => ({
            ok: true,
            status: 200,
            json: () => Promise.resolve(body),
        });

        const issueWithTags = (tags: Array<string | number>) =>
            okResponse({
                issue: {
                    ...sampleIssueResponse.issue,
                    tags: tags.map((id) => ({ id })),
                },
            });

        it.each([
            {
                name: "adds a tag and keeps the others",
                current: ["recurring", "urgent"],
                args: { addTags: ["ready"] },
                sent: "recurring urgent ready",
            },
            {
                name: "removes a tag and keeps the others",
                current: ["recurring", "ready"],
                args: { removeTags: ["ready"] },
                sent: "recurring",
            },
            {
                name: "sends an empty list when the last tag is removed",
                current: ["ready"],
                args: { removeTags: ["ready"] },
                sent: "",
            },
            {
                name: "does not repeat a tag the issue already has",
                current: ["ready", "ready"],
                args: { addTags: ["ready"] },
                sent: "ready",
            },
        ])("$name", async ({ current, args, sent }) => {
            mockFetch
                .mockResolvedValueOnce(issueWithTags(current))
                .mockResolvedValueOnce(okResponse({}))
                .mockResolvedValueOnce(
                    issueWithTags(sent ? sent.split(" ") : []),
                );

            const { client, cleanup } = await createTestClientServer();

            try {
                const result = (await client.callTool({
                    name: "update-issue",
                    arguments: { issueId: "12345", ...args },
                })) as ToolResult;

                expect(result.isError).toBeFalsy();
                const [, putOptions] = mockFetch.mock.calls[1] as [
                    string,
                    RequestInit,
                ];
                expect(putOptions.method).toBe("PUT");
                const body = JSON.parse(
                    putOptions.body as string,
                ) as IssueRequestBody;
                expect(body.issue).toEqual({ tags: sent });
                expect(Object.keys(parseUpdateResult(result)).sort()).toEqual([
                    "issue",
                    "journalPagination",
                ]);
            } finally {
                await cleanup();
            }
        });

        it.each([
            {
                name: "a removed tag that was not on the issue",
                current: ["Ready", "urgent"],
                args: { removeTags: ["ready", "urgent"] },
                sent: "Ready",
                saved: ["Ready"],
                notFound: ["ready"],
                tagsError: undefined,
            },
            {
                name: "adds and removes that did not take effect",
                current: ["recurring", "urgent"],
                args: {
                    addTags: ["ready", "recurring"],
                    removeTags: ["urgent"],
                },
                sent: "recurring ready",
                saved: ["recurring", "urgent"],
                notFound: undefined,
                tagsError: "(not added: ready; not removed: urgent)",
            },
            {
                name: "an added tag saved with different letter case",
                current: [],
                args: { addTags: ["Ready"] },
                sent: "Ready",
                saved: ["ready"],
                notFound: undefined,
                tagsError: "(not added: Ready)",
            },
            {
                name: "a tag both added and removed",
                current: ["urgent"],
                args: { addTags: ["ready"], removeTags: ["ready"] },
                sent: "urgent",
                saved: ["urgent"],
                notFound: ["ready"],
                tagsError: "(not added: ready)",
            },
            {
                name: "tags that cannot be read afterwards",
                current: ["ready"],
                args: { removeTags: ["ready"] },
                sent: "",
                saved: [7],
                notFound: undefined,
                tagsError: "could not be checked",
            },
        ])(
            "reports $name",
            async ({ current, args, sent, saved, notFound, tagsError }) => {
                mockFetch
                    .mockResolvedValueOnce(issueWithTags(current))
                    .mockResolvedValueOnce(okResponse({}))
                    .mockResolvedValueOnce(issueWithTags(saved));

                const { client, cleanup } = await createTestClientServer();

                try {
                    const result = (await client.callTool({
                        name: "update-issue",
                        arguments: { issueId: "12345", ...args },
                    })) as ToolResult;

                    expect(result.isError).toBeFalsy();
                    const [, putOptions] = mockFetch.mock.calls[1] as [
                        string,
                        RequestInit,
                    ];
                    const body = JSON.parse(
                        putOptions.body as string,
                    ) as IssueRequestBody;
                    expect(body.issue).toEqual({ tags: sent });
                    const data = parseUpdateResult(result);
                    expect(data.issue).toBeDefined();
                    expect(data.remove_tags_not_found).toEqual(notFound);
                    if (tagsError === undefined) {
                        expect(data.tags_error).toBeUndefined();
                    } else {
                        expect(data.tags_error).toContain(tagsError);
                    }
                } finally {
                    await cleanup();
                }
            },
        );

        it("reports unchecked tags and logs time when the re-read fails", async () => {
            mockFetch
                .mockResolvedValueOnce(issueWithTags(["recurring"]))
                .mockResolvedValueOnce(okResponse({}))
                .mockResolvedValueOnce({
                    ok: false,
                    status: 503,
                    statusText: "Service Unavailable",
                    headers: new Headers(),
                })
                .mockResolvedValueOnce(okResponse(sampleTimeEntryResponse));

            const { client, cleanup } = await createTestClientServer();

            try {
                const result = (await client.callTool({
                    name: "update-issue",
                    arguments: {
                        issueId: "12345",
                        addTags: ["ready"],
                        removeTags: ["urgent"],
                        logHours: 1.5,
                        logActivityId: 2,
                    },
                })) as ToolResult;

                expect(result.isError).toBeFalsy();
                const data = parseUpdateResult(result);
                expect(data.issue_error).toContain("503");
                expect(data.tags_error).toContain("could not be checked");
                expect(data.remove_tags_not_found).toEqual(["urgent"]);
                expect(data.time_entry).toBeDefined();
            } finally {
                await cleanup();
            }
        });

        it("ignores the shape of tags when no tag change is requested", async () => {
            mockFetch
                .mockResolvedValueOnce(okResponse({}))
                .mockResolvedValueOnce(issueWithTags([7]));

            const { client, cleanup } = await createTestClientServer();

            try {
                const result = (await client.callTool({
                    name: "update-issue",
                    arguments: { issueId: "12345", statusId: 2 },
                })) as ToolResult;

                expect(result.isError).toBeFalsy();
                expect(parseUpdateResult(result).tags_error).toBeUndefined();
            } finally {
                await cleanup();
            }
        });

        it.each([
            { name: "no tags field", current: okResponse(sampleIssueResponse) },
            { name: "numeric tag ids", current: issueWithTags([7]) },
        ])(
            "writes nothing when the server returns $name",
            async ({ current }) => {
                mockFetch.mockResolvedValueOnce(current);

                const { client, cleanup } = await createTestClientServer();

                try {
                    const result = (await client.callTool({
                        name: "update-issue",
                        arguments: {
                            issueId: "12345",
                            statusId: 2,
                            addTags: ["ready"],
                        },
                    })) as ToolResult;

                    expect(result.isError).toBe(true);
                    expect(getTextContent(result)).toContain("redmine_tagging");
                    expect(mockFetch).toHaveBeenCalledTimes(1);
                } finally {
                    await cleanup();
                }
            },
        );

        it("rejects a tag that the plugin would split", async () => {
            const { client, cleanup } = await createTestClientServer();

            try {
                const result = (await client.callTool({
                    name: "update-issue",
                    arguments: { issueId: "12345", addTags: ["two words"] },
                })) as ToolResult;

                expect(result.isError).toBe(true);
                expect(mockFetch).not.toHaveBeenCalled();
            } finally {
                await cleanup();
            }
        });
    });

    it("updates multiple fields", async () => {
        mockFetch
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: () => Promise.resolve({}),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: () => Promise.resolve(sampleUpdatedIssueResponse),
            });

        const { client, cleanup } = await createTestClientServer();

        try {
            await client.callTool({
                name: "update-issue",
                arguments: {
                    issueId: "12345",
                    statusId: 2,
                    assignedToId: 3,
                    doneRatio: 75,
                },
            });

            const [, putOptions] = mockFetch.mock.calls[0] as [
                string,
                RequestInit,
            ];
            const body = JSON.parse(
                putOptions.body as string,
            ) as IssueRequestBody;
            expect(body.issue.status_id).toBe(2);
            expect(body.issue.assigned_to_id).toBe(3);
            expect(body.issue.done_ratio).toBe(75);
        } finally {
            await cleanup();
        }
    });

    it("adds notes to an issue", async () => {
        mockFetch
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: () => Promise.resolve({}),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: () => Promise.resolve(sampleUpdatedIssueResponse),
            });

        const { client, cleanup } = await createTestClientServer();

        try {
            await client.callTool({
                name: "update-issue",
                arguments: {
                    issueId: "12345",
                    notes: "This is a comment",
                    privateNotes: true,
                },
            });

            const [, putOptions] = mockFetch.mock.calls[0] as [
                string,
                RequestInit,
            ];
            const body = JSON.parse(
                putOptions.body as string,
            ) as IssueRequestBody;
            expect(body.issue.notes).toBe("This is a comment");
            expect(body.issue.private_notes).toBe(true);
        } finally {
            await cleanup();
        }
    });

    it("updates issue and logs time in same call", async () => {
        // PUT update, GET updated issue, POST time entry
        mockFetch
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: () => Promise.resolve({}),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: () => Promise.resolve(sampleUpdatedIssueResponse),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 201,
                json: () => Promise.resolve(sampleTimeEntryResponse),
            });

        const { client, cleanup } = await createTestClientServer();

        try {
            const result = (await client.callTool({
                name: "update-issue",
                arguments: {
                    issueId: "12345",
                    statusId: 2,
                    logHours: 1.5,
                    logActivityId: 2,
                    logComments: "Worked on bug fix",
                },
            })) as ToolResult;

            expect(mockFetch).toHaveBeenCalledTimes(3);

            // Verify time entry POST
            const [timeUrl, timeOptions] = mockFetch.mock.calls[2] as [
                string,
                RequestInit,
            ];
            expect(timeUrl).toBe("https://test.redmine.com/time_entries.json");
            expect(timeOptions.method).toBe("POST");

            const timeBody = JSON.parse(
                timeOptions.body as string,
            ) as TimeEntryRequestBody;
            expect(timeBody.time_entry.issue_id).toBe(12345);
            expect(timeBody.time_entry.hours).toBe(1.5);
            expect(timeBody.time_entry.activity_id).toBe(2);
            expect(timeBody.time_entry.comments).toBe("Worked on bug fix");

            // Verify response includes both
            expect(result.isError).toBeFalsy();
            const data = parseUpdateResult(result);
            expect(Object.keys(data).sort()).toEqual([
                "issue",
                "journalPagination",
                "time_entry",
            ]);
            expect(data.issue).toBeDefined();
            expect(data.time_entry).toBeDefined();
            expect(data.time_entry?.hours).toBe(1.5);
        } finally {
            await cleanup();
        }
    });

    it("logs time only with notes (no field changes)", async () => {
        mockFetch
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: () => Promise.resolve({}),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: () => Promise.resolve(sampleIssueResponse),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 201,
                json: () => Promise.resolve(sampleTimeEntryResponse),
            });

        const { client, cleanup } = await createTestClientServer();

        try {
            const result = (await client.callTool({
                name: "update-issue",
                arguments: {
                    issueId: "12345",
                    notes: "Logging time",
                    logHours: 2.0,
                    logActivityId: 1,
                },
            })) as ToolResult;

            expect(result.isError).toBeFalsy();
            const data = parseUpdateResult(result);
            expect(data.time_entry).toBeDefined();
        } finally {
            await cleanup();
        }
    });

    it("uses default activity when not specified", async () => {
        // PUT update, GET updated issue, GET activities, POST time entry
        mockFetch
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: () => Promise.resolve({}),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: () => Promise.resolve(sampleUpdatedIssueResponse),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: () => Promise.resolve(sampleActivitiesResponse),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 201,
                json: () => Promise.resolve(sampleTimeEntryResponse),
            });

        const { client, cleanup } = await createTestClientServer();

        try {
            const result = (await client.callTool({
                name: "update-issue",
                arguments: {
                    issueId: "12345",
                    logHours: 1.0,
                    // No logActivityId provided
                },
            })) as ToolResult;

            expect(mockFetch).toHaveBeenCalledTimes(4);

            // Verify activities were fetched
            const [activitiesUrl] = mockFetch.mock.calls[2] as [
                string,
                RequestInit,
            ];
            expect(activitiesUrl).toContain(
                "/enumerations/time_entry_activities.json",
            );

            // Verify default activity (id: 2) was used
            const [, timeOptions] = mockFetch.mock.calls[3] as [
                string,
                RequestInit,
            ];
            const timeBody = JSON.parse(
                timeOptions.body as string,
            ) as TimeEntryRequestBody;
            expect(timeBody.time_entry.activity_id).toBe(2); // Development is default

            expect(result.isError).toBeFalsy();
        } finally {
            await cleanup();
        }
    });

    it("updates issue with custom fields", async () => {
        mockFetch
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: () => Promise.resolve({}),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: () => Promise.resolve(sampleUpdatedIssueResponse),
            });

        const { client, cleanup } = await createTestClientServer();

        try {
            await client.callTool({
                name: "update-issue",
                arguments: {
                    issueId: "12345",
                    customFields: [
                        { id: 1, value: "Sprint 5" },
                        { id: 2, value: ["val1", "val2"] },
                    ],
                },
            });

            const [, putOptions] = mockFetch.mock.calls[0] as [
                string,
                RequestInit,
            ];
            const body = JSON.parse(
                putOptions.body as string,
            ) as IssueRequestBody;
            expect(body.issue.custom_fields).toEqual([
                { id: 1, value: "Sprint 5" },
                { id: 2, value: ["val1", "val2"] },
            ]);
        } finally {
            await cleanup();
        }
    });

    it("updates issue with fixed version and category", async () => {
        mockFetch
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: () => Promise.resolve({}),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: () => Promise.resolve(sampleUpdatedIssueResponse),
            });

        const { client, cleanup } = await createTestClientServer();

        try {
            await client.callTool({
                name: "update-issue",
                arguments: {
                    issueId: "12345",
                    fixedVersionId: 7,
                    categoryId: 3,
                },
            });

            const [, putOptions] = mockFetch.mock.calls[0] as [
                string,
                RequestInit,
            ];
            const body = JSON.parse(
                putOptions.body as string,
            ) as IssueRequestBody;
            expect(body.issue.fixed_version_id).toBe(7);
            expect(body.issue.category_id).toBe(3);
        } finally {
            await cleanup();
        }
    });

    it("handles issue ID with # prefix", async () => {
        mockFetch
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: () => Promise.resolve({}),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: () => Promise.resolve(sampleUpdatedIssueResponse),
            });

        const { client, cleanup } = await createTestClientServer();

        try {
            await client.callTool({
                name: "update-issue",
                arguments: {
                    issueId: "#12345",
                    subject: "Test",
                },
            });

            const [putUrl] = mockFetch.mock.calls[0] as [string, RequestInit];
            expect(putUrl).toBe("https://test.redmine.com/issues/12345.json");
        } finally {
            await cleanup();
        }
    });

    it("handles 404 error for non-existent issue", async () => {
        mockFetch.mockResolvedValueOnce({
            ok: false,
            status: 404,
            statusText: "Not Found",
        });

        const { client, cleanup } = await createTestClientServer();

        try {
            const result = (await client.callTool({
                name: "update-issue",
                arguments: {
                    issueId: "99999",
                    subject: "Test",
                },
            })) as ToolResult;

            expect(result.isError).toBe(true);
            const errorText = getTextContent(result);
            expect(errorText).toContain("404");
        } finally {
            await cleanup();
        }
    });

    it("handles partial failure when time entry fails", async () => {
        // PUT succeeds, GET succeeds, POST time entry fails
        mockFetch
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: () => Promise.resolve({}),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: () => Promise.resolve(sampleUpdatedIssueResponse),
            })
            .mockResolvedValueOnce({
                ok: false,
                status: 422,
                statusText: "Unprocessable Entity",
            });

        const { client, cleanup } = await createTestClientServer();

        try {
            const result = (await client.callTool({
                name: "update-issue",
                arguments: {
                    issueId: "12345",
                    statusId: 2,
                    logHours: 1.5,
                    logActivityId: 999, // Invalid activity
                },
            })) as ToolResult;

            // Should not be a total error since issue was updated
            expect(result.isError).toBeFalsy();
            const data = parseUpdateResult(result);
            expect(data.issue).toBeDefined();
            expect(data.time_entry_error).toBeDefined();
            expect(data.time_entry_error).toContain("422");
        } finally {
            await cleanup();
        }
    });

    it.each([
        {
            name: "an error status",
            readback: {
                ok: false,
                status: 503,
                statusText: "Service Unavailable",
                headers: new Headers(),
            },
            reason: "503",
        },
        {
            name: "a body that is not JSON",
            readback: {
                ok: true,
                status: 200,
                json: () => Promise.reject(new Error("Unexpected token")),
            },
            reason: "Unexpected token",
        },
    ])(
        "reports the write and logs time when the re-read returns $name",
        async ({ readback, reason }) => {
            mockFetch
                .mockResolvedValueOnce({
                    ok: true,
                    status: 200,
                    json: () => Promise.resolve({}),
                })
                .mockResolvedValueOnce(readback)
                .mockResolvedValueOnce({
                    ok: true,
                    status: 201,
                    json: () => Promise.resolve(sampleTimeEntryResponse),
                });

            const { client, cleanup } = await createTestClientServer();

            try {
                const result = (await client.callTool({
                    name: "update-issue",
                    arguments: {
                        issueId: "12345",
                        notes: "Test note",
                        logHours: 1.5,
                        logActivityId: 2,
                    },
                })) as ToolResult;

                expect(result.isError).toBeFalsy();
                const data = parseUpdateResult(result);
                expect(data.issue).toBeUndefined();
                expect(data.issue_error).toContain("The issue was updated");
                expect(data.issue_error).toContain(reason);
                expect(data.time_entry?.hours).toBe(1.5);
                expect(mockFetch).toHaveBeenCalledTimes(3);
            } finally {
                await cleanup();
            }
        },
    );

    it("returns error for invalid issue ID format", async () => {
        const { client, cleanup } = await createTestClientServer();

        try {
            const result = (await client.callTool({
                name: "update-issue",
                arguments: {
                    issueId: "not-a-number",
                    subject: "Test",
                },
            })) as ToolResult;

            expect(result.isError).toBe(true);
            const errorText = getTextContent(result);
            expect(errorText).toContain("Invalid issue ID");
        } finally {
            await cleanup();
        }
    });
});
