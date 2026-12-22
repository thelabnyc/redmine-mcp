import * as z from "zod";

import { parseIssueId, tagSchema } from "../tools/utils.js";

/**
 * The ticket filters shared by `list-issues` and both event types.
 *
 * Redmine silently ignores every other filter except the project when a saved
 * query is given, so that combination is refused here. An event for a ticket
 * the caller meant to exclude could start an agent on it. Blank values and
 * unknown keys are refused for the same reason: they would not filter anything.
 */
export const issueFilterSchema = z
    .strictObject({
        issueIds: z
            .array(
                z
                    .union([z.string(), z.number()])
                    .refine((issueId) => parseIssueId(issueId).success, {
                        message: "Must be an issue ID, e.g. 123 or #123",
                    }),
            )
            .min(1)
            .optional()
            .describe(
                "Filter by issue IDs. Strings may include a leading #, e.g. '#123'.",
            ),
        projectId: z
            .union([z.string().regex(/\S/, "Must not be blank"), z.number()])
            .optional()
            .describe(
                "Filter by project ID or identifier (e.g., 'my-project' or 154)",
            ),
        trackerId: z.number().optional().describe("Filter by tracker ID"),
        statusId: z
            .union([z.number(), z.enum(["open", "closed", "*"])])
            .optional()
            .describe(
                "Filter by status: a status ID, 'open', 'closed', or '*' for all",
            ),
        assignedToId: z
            .union([z.number(), z.literal("me")])
            .optional()
            .describe("Filter by assignee user ID, or 'me'"),
        parentId: z.number().optional().describe("Filter by parent issue ID"),
        tag: tagSchema
            .optional()
            .describe(
                "Filter by one tag, e.g. 'recurring'. Requires the redmine_tagging plugin.",
            ),
        customFields: z
            .array(
                z.object({
                    id: z.number(),
                    value: z.string().regex(/\S/, "Must not be blank"),
                }),
            )
            .optional()
            .describe(
                "Filter by custom fields. Each item becomes cf_<id>=value.",
            ),
        queryId: z
            .number()
            .optional()
            .describe(
                "Saved query ID. Use list-queries to discover available IDs. The only filter it can be combined with is projectId, since Redmine ignores the others.",
            ),
    })
    .refine(
        (filter) =>
            filter.queryId === undefined ||
            Object.keys(filter).every(
                (key) => key === "queryId" || key === "projectId",
            ),
        {
            path: ["queryId"],
            message:
                "A saved query can only be combined with a project, since Redmine ignores the other filters",
        },
    )
    .refine(
        ({ customFields = [] }) =>
            new Set(customFields.map(({ id }) => id)).size ===
            customFields.length,
        {
            path: ["customFields"],
            message: "Each custom field ID can only be given once",
        },
    );

/** The filters for `issue.updated`. Redmine can't list a query's recent changes. */
export const updatedFilterSchema = issueFilterSchema.refine(
    ({ queryId }) => queryId === undefined,
    {
        path: ["queryId"],
        message: "A saved query only works with issue.matched",
    },
);

export type IssueFilter = z.infer<typeof issueFilterSchema>;
