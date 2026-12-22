import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";

import { issueFilterSchema } from "../events/filter.js";
import type { RedmineClient } from "../redmine.js";

export function registerListIssuesTool(
    server: McpServer,
    redmineClient: RedmineClient,
): void {
    server.registerTool(
        "list-issues",
        {
            title: "List Redmine Issues",
            description:
                "List Redmine issues with optional filters. Returns full issue objects from Redmine plus pagination metadata. Use list-queries to discover saved query IDs for queryId.",
            inputSchema: z.object({
                ...issueFilterSchema.shape,
                queryId: issueFilterSchema.shape.queryId.describe(
                    "Saved query ID. Use list-queries to discover available IDs. The only filter it can be combined with is projectId, since Redmine ignores the others. Sorting, pagination, and include options still work.",
                ),
                createdOn: z
                    .string()
                    .optional()
                    .describe("Filter by Redmine created_on expression"),
                updatedOn: z
                    .string()
                    .optional()
                    .describe("Filter by Redmine updated_on expression"),
                includeAttachments: z
                    .boolean()
                    .optional()
                    .describe("Include issue attachments"),
                includeRelations: z
                    .boolean()
                    .optional()
                    .describe("Include issue relations"),
                sort: z
                    .string()
                    .optional()
                    .describe(
                        "Sort field and direction, e.g. 'updated_on:desc'",
                    ),
                limit: z
                    .number()
                    .optional()
                    .describe("Maximum number of issues to return"),
                offset: z
                    .number()
                    .optional()
                    .describe("Number of issues to skip for pagination"),
            }),
        },
        async ({
            issueIds,
            projectId,
            trackerId,
            statusId,
            assignedToId,
            parentId,
            createdOn,
            updatedOn,
            tag,
            customFields,
            queryId,
            includeAttachments,
            includeRelations,
            sort,
            limit,
            offset,
        }) => {
            try {
                const result = await redmineClient.listIssues({
                    issueIds,
                    projectId,
                    trackerId,
                    statusId,
                    assignedToId,
                    parentId,
                    createdOn,
                    updatedOn,
                    tag,
                    customFields,
                    queryId,
                    includeAttachments,
                    includeRelations,
                    sort,
                    limit,
                    offset,
                });

                return {
                    content: [
                        {
                            type: "text" as const,
                            text: JSON.stringify(result, null, 2),
                        },
                    ],
                };
            } catch (error) {
                const message =
                    error instanceof Error ? error.message : String(error);
                return {
                    isError: true,
                    content: [
                        {
                            type: "text" as const,
                            text: `Error listing issues: ${message}`,
                        },
                    ],
                };
            }
        },
    );
}
