import * as z from "zod";

import {
    type ListIssuesOptions,
    type ListIssuesResult,
    RedmineApiError,
    type RedmineClient,
    type RedmineIssue,
    type RedmineJournal,
} from "../redmine.js";
import type { IssueFilter } from "./filter.js";

const MAX_MATCHES = 500;
const DEFAULT_MAX_EVENTS = 100;
const PAGE_SIZE = 100;
const LIST_ATTEMPTS = 2;
const MAX_JOURNAL_READS = 20;
const OVERLAP_MS = 60_000;
const SETTLED_MS = 2_000;

const namedSchema = z.object({ id: z.number(), name: z.string() });

export const matchedDataSchema = z.object({
    issueId: z.number(),
    subject: z.string(),
    url: z.string(),
    status: namedSchema,
    assignee: namedSchema.nullable(),
    priority: namedSchema,
});

export const updatedDataSchema = matchedDataSchema.extend({
    journalId: z.number(),
    author: namedSchema,
    changedFields: z.array(z.string()),
});

export type MatchedData = z.infer<typeof matchedDataSchema>;
export type UpdatedData = z.infer<typeof updatedDataSchema>;

export interface TicketEvent<Data> {
    /** Stays the same whenever the same change is returned again. */
    eventId: string;
    timestamp: string;
    data: Data;
}

export interface EventPage<Data> {
    events: Array<TicketEvent<Data>>;
    cursor: string;
    /** `maxEvents` cut this page short, so checking again returns more. */
    hasMore: boolean;
}

export type CheckError =
    | { kind: "invalid-cursor"; message: string }
    | { kind: "too-many-matches"; message: string }
    /** Repeating the request won't help. `status` is set if Redmine refused it. */
    | { kind: "rejected"; status: number | null; message: string }
    /** A 429, a 5xx or a network error: retry later from the same cursor. */
    | { kind: "unavailable"; message: string; retryAfterMs: number | null };

interface Failure {
    success: false;
    error: CheckError;
}

export type Result<T> = { success: true; value: T } | Failure;

export interface CheckContext {
    client: RedmineClient;
    /** Most events to return from one call. */
    maxEvents?: number;
}

/**
 * Returns the events since `cursor`, and the cursor to pass next time.
 *
 * A `null` cursor starts from now: it returns no events, only a cursor. The
 * cursor moves past an event only once that event has been returned.
 *
 * Requests go out one at a time. A check that finds nothing new makes one, or
 * one for every 100 tickets of a saved query.
 */
export type Check<Data> = (
    context: CheckContext,
    filter: IssueFilter,
    cursor: string | null,
) => Promise<Result<EventPage<Data>>>;

const idSchema = z.int().positive();
const epochMsSchema = z.int().nonnegative().max(8.64e15);

const matchedCursorSchema = z.strictObject({
    matching: z.array(idSchema),
    /** What the newest match looked like. `null` means read the full list. */
    newest: z.string().nullable(),
});

const updatedCursorSchema = z.strictObject({
    /** Tickets updated before this have been dealt with. */
    issuesFrom: epochMsSchema,
    /** Journals created before this have been dealt with. */
    journalsFrom: epochMsSchema,
    /** Tickets already read, with their `updated_on` at the time. */
    read: z.array(z.tuple([idSchema, epochMsSchema])),
    /** Journals already returned, with their `created_on`. */
    returned: z.array(z.tuple([idSchema, epochMsSchema])),
});

type MatchedCursor = z.infer<typeof matchedCursorSchema>;
type UpdatedCursor = z.infer<typeof updatedCursorSchema>;

function encodeCursor(cursor: MatchedCursor | UpdatedCursor): string {
    return JSON.stringify(cursor);
}

/**
 * An `issue.matched` cursor from before anything matched. Checking from it
 * returns every current match first, where `null` would skip them.
 */
export const REPORT_CURRENT_MATCHES = encodeCursor({
    matching: [],
    newest: null,
});

function decodeCursor<T>(schema: z.ZodType<T>, cursor: string): Result<T> {
    const parsed = z
        .string()
        .transform((text, context): unknown => {
            try {
                return JSON.parse(text);
            } catch {
                context.addIssue("Not JSON");
                return z.NEVER;
            }
        })
        .pipe(schema)
        .safeParse(cursor);

    return parsed.success
        ? { success: true, value: parsed.data }
        : {
              success: false,
              error: {
                  kind: "invalid-cursor",
                  message:
                      "The cursor is not valid for this event type. Start again without one.",
              },
          };
}

function toCheckError(error: unknown): CheckError {
    if (error instanceof RedmineApiError) {
        const { status, message, retryAfterMs } = error;
        return status === 429 || status >= 500
            ? { kind: "unavailable", message, retryAfterMs }
            : { kind: "rejected", status, message };
    }
    // How `fetch` reports a connection that failed or broke off.
    if (error instanceof TypeError && error.cause instanceof Error) {
        return {
            kind: "unavailable",
            message: `${error.message} (${error.cause.message})`,
            retryAfterMs: null,
        };
    }
    return {
        kind: "rejected",
        status: null,
        message: error instanceof Error ? error.message : String(error),
    };
}

async function request<T>(response: Promise<T>): Promise<Result<T>> {
    try {
        return { success: true, value: await response };
    } catch (error) {
        return { success: false, error: toCheckError(error) };
    }
}

/**
 * Lists issues, with the time on Redmine's side when it answered. The local
 * clock may be off from the one behind Redmine's own timestamps.
 */
async function listWithTime(
    client: RedmineClient,
    options: ListIssuesOptions,
): Promise<Result<ListIssuesResult & { respondedAt: number }>> {
    let respondedAt = Number.NaN;
    const listed = await request(
        client.listIssues(options, ({ headers }) => {
            respondedAt = Date.parse(headers.get("date") ?? "");
        }),
    );
    return listed.success
        ? {
              success: true,
              value: {
                  ...listed.value,
                  respondedAt: Number.isNaN(respondedAt)
                      ? Date.now()
                      : respondedAt,
              },
          }
        : listed;
}

function tooManyMatches(total: number): Result<never> {
    return {
        success: false,
        error: {
            kind: "too-many-matches",
            message: `The filter matches ${total} tickets and the limit is ${MAX_MATCHES}. Narrow the filter.`,
        },
    };
}

/**
 * Lists every ticket, in no set order since a saved query can impose its own.
 * A ticket that leaves the list between two page requests shifts the rest,
 * which can hide one, so a total that changes on the way starts the list again.
 */
async function listAll(
    client: RedmineClient,
    options: ListIssuesOptions,
    maxMatches: number,
): Promise<Result<{ issues: RedmineIssue[]; respondedAt: number }>> {
    for (let attempt = 0; attempt < LIST_ATTEMPTS; attempt += 1) {
        const issues = new Map<number, RedmineIssue>();
        let first: { total: number; respondedAt: number } | null = null;
        let offset = 0;

        for (;;) {
            const page = await listWithTime(client, {
                ...options,
                sort: "id",
                limit: PAGE_SIZE,
                offset,
            });
            if (!page.success) {
                return page;
            }
            const { issues: rows, total_count: total } = page.value;
            if (total > maxMatches) {
                return tooManyMatches(total);
            }
            first ??= { total, respondedAt: page.value.respondedAt };
            if (total !== first.total) {
                break;
            }
            offset += rows.length;
            for (const issue of rows) {
                issues.set(issue.id, issue);
            }
            if (issues.size === total) {
                return {
                    success: true,
                    value: {
                        issues: [...issues.values()],
                        respondedAt: first.respondedAt,
                    },
                };
            }
            if (rows.length === 0 || offset >= total) {
                break;
            }
        }
    }

    return {
        success: false,
        error: {
            kind: "unavailable",
            message: "The list of tickets kept changing while it was read",
            retryAfterMs: null,
        },
    };
}

function describeIssue(
    client: RedmineClient,
    issue: RedmineIssue,
): MatchedData {
    const named = ({ id, name }: { id: number; name: string }) => ({
        id,
        name,
    });
    return {
        issueId: issue.id,
        subject: issue.subject,
        url: client.issueUrl(issue.id),
        status: named(issue.status),
        assignee: issue.assigned_to ? named(issue.assigned_to) : null,
        priority: named(issue.priority),
    };
}

function describeNewest(
    total: number,
    newest: RedmineIssue | undefined,
): string {
    return [total, newest?.id, newest?.updated_on].join(" ");
}

/**
 * `issue.matched`: a ticket starts matching the filter. It fires again only
 * after a check has seen the ticket outside the filter.
 *
 * With no status in the filter only open tickets match, as in `list-issues`, so
 * closing a ticket takes it out and reopening it fires again.
 *
 * The full list is read only when the number of matches or the newest one has
 * changed. That misses a ticket that starts matching without being updated
 * itself while another stops matching. The next change that shows picks it up.
 */
export const checkMatched: Check<MatchedData> = async (
    { client, maxEvents = DEFAULT_MAX_EVENTS },
    filter,
    cursor,
) => {
    const decoded =
        cursor === null ? null : decodeCursor(matchedCursorSchema, cursor);
    if (decoded?.success === false) {
        return decoded;
    }
    const previous = decoded === null ? null : decoded.value;

    // A saved query can override the sort order, which would hide the newest match.
    const canProbe = filter.queryId === undefined;
    let newest: string | null = null;
    if (canProbe && previous !== null && previous.newest !== null) {
        const probe = await request(
            client.listIssues({
                ...filter,
                sort: "updated_on:desc",
                limit: 1,
            }),
        );
        if (!probe.success) {
            return probe;
        }
        const { issues, total_count: total } = probe.value;
        newest = describeNewest(total, issues.at(0));
        if (newest === previous.newest) {
            return {
                success: true,
                value: {
                    events: [],
                    cursor: encodeCursor(previous),
                    hasMore: false,
                },
            };
        }
    }

    const listed = await listAll(client, filter, MAX_MATCHES);
    if (!listed.success) {
        return listed;
    }
    const issues = listed.value.issues.sort((a, b) => a.id - b.id);

    const known = new Set(
        previous === null ? issues.map(({ id }) => id) : previous.matching,
    );
    const entered = issues.filter(({ id }) => !known.has(id));
    const returned = entered.slice(0, maxEvents);
    const stillMatching = issues.filter(({ id }) => known.has(id));
    const hasMore = returned.length < entered.length;

    if (canProbe && newest === null) {
        newest = describeNewest(
            issues.length,
            issues.reduce<RedmineIssue | undefined>(
                (latest, issue) =>
                    latest === undefined ||
                    issue.updated_on >= latest.updated_on
                        ? issue
                        : latest,
                undefined,
            ),
        );
    }

    return {
        success: true,
        value: {
            events: returned.map((issue) => ({
                eventId: `${issue.id}:${issue.updated_on}`,
                timestamp: issue.updated_on,
                data: describeIssue(client, issue),
            })),
            cursor: encodeCursor({
                matching: [...stillMatching, ...returned].map(({ id }) => id),
                newest: hasMore ? null : newest,
            }),
            hasMore,
        },
    };
};

function changedFields(issue: RedmineIssue, journal: RedmineJournal): string[] {
    const fields = journal.details.map(({ property, name }) => {
        switch (property) {
            case "attr":
                return name;
            case "cf":
                return (
                    issue.custom_fields?.find(({ id }) => String(id) === name)
                        ?.name ?? `cf_${name}`
                );
            default:
                return property;
        }
    });
    if (journal.notes) {
        fields.push("notes");
    }
    return [...new Set(fields)];
}

/**
 * `issue.updated`: one event per journal entry on the tickets that match.
 *
 * With no status in the filter tickets in every status match, since the default
 * of open tickets would hide the update that closes one. The filter applies to
 * the ticket as it is now, so an update that takes a ticket out of the filter
 * is not returned.
 *
 * One check reads the journals of a limited number of tickets, oldest update
 * first. The cursor carries the rest over to the next check, without setting
 * `hasMore`, so that a burst of updates does not become a burst of requests.
 */
export const checkUpdated: Check<UpdatedData> = async (
    { client, maxEvents = DEFAULT_MAX_EVENTS },
    filter,
    cursor,
) => {
    const decoded =
        cursor === null ? null : decodeCursor(updatedCursorSchema, cursor);
    if (decoded?.success === false) {
        return decoded;
    }

    const usesQuery = filter.queryId !== undefined;
    const options: ListIssuesOptions = usesQuery
        ? filter
        : { ...filter, statusId: filter.statusId ?? "*" };

    if (decoded === null) {
        const now = await listWithTime(client, { ...options, limit: 1 });
        if (!now.success) {
            return now;
        }
        if (usesQuery && now.value.total_count > MAX_MATCHES) {
            return tooManyMatches(now.value.total_count);
        }
        const { respondedAt } = now.value;
        return {
            success: true,
            value: {
                events: [],
                cursor: encodeCursor({
                    issuesFrom: respondedAt,
                    journalsFrom: respondedAt,
                    read: [],
                    returned: [],
                }),
                hasMore: false,
            },
        };
    }

    const { issuesFrom, journalsFrom } = decoded.value;
    const read = new Map(decoded.value.read);
    const returned = new Map(decoded.value.returned);

    const listed = await listAll(
        client,
        {
            ...options,
            updatedOn: `>=${new Date(issuesFrom).toISOString().replace(/\.\d+Z$/, "Z")}`,
        },
        // Redmine ignores the time filter on a saved query and lists all of it.
        usesQuery ? MAX_MATCHES : Infinity,
    );
    if (!listed.success) {
        return listed;
    }
    const { respondedAt } = listed.value;
    const pending = listed.value.issues
        .map(({ id, updated_on }) => ({
            id,
            updatedOn: Date.parse(updated_on),
        }))
        .filter(
            ({ id, updatedOn }) =>
                updatedOn >= issuesFrom && read.get(id) !== updatedOn,
        )
        .sort((a, b) => a.updatedOn - b.updatedOn || a.id - b.id);

    const events: Array<TicketEvent<UpdatedData>> = [];
    let hasMore = false;
    let done = 0;
    let doneUntil = issuesFrom;

    for (const { id, updatedOn } of pending.slice(0, MAX_JOURNAL_READS)) {
        const response = await request(
            client.getIssue(id, { journalLimit: Number.MAX_SAFE_INTEGER }),
        );
        if (response.success) {
            const { issue } = response.value;
            const fresh = (issue.journals ?? []).filter(
                (journal) =>
                    !returned.has(journal.id) &&
                    Date.parse(journal.created_on) >= journalsFrom,
            );
            const fitting = fresh.slice(0, maxEvents - events.length);
            for (const journal of fitting) {
                returned.set(journal.id, Date.parse(journal.created_on));
                events.push({
                    eventId: String(journal.id),
                    timestamp: journal.created_on,
                    data: {
                        ...describeIssue(client, issue),
                        journalId: journal.id,
                        author: {
                            id: journal.user.id,
                            name: journal.user.name,
                        },
                        changedFields: changedFields(issue, journal),
                    },
                });
            }
            if (fitting.length < fresh.length) {
                hasMore = true;
                break;
            }
        } else if (
            response.error.kind !== "rejected" ||
            // Otherwise it was deleted or made private since the list was read.
            (response.error.status !== 403 && response.error.status !== 404)
        ) {
            return response;
        }

        // Another update in the same second would leave `updated_on` as it is.
        if (respondedAt - updatedOn >= SETTLED_MS) {
            read.set(id, updatedOn);
        }
        done += 1;
        doneUntil = updatedOn;
    }

    // Redmine can save an update a little after the time it puts on it.
    const overlapFrom = Math.max(0, respondedAt - OVERLAP_MS);
    const isDone = done === pending.length;
    const nextIssuesFrom = Math.max(
        issuesFrom,
        isDone ? overlapFrom : Math.min(doneUntil, overlapFrom),
    );
    const nextJournalsFrom = isDone
        ? Math.max(journalsFrom, overlapFrom)
        : journalsFrom;

    return {
        success: true,
        value: {
            events: events.sort((a, b) => a.data.journalId - b.data.journalId),
            cursor: encodeCursor({
                issuesFrom: nextIssuesFrom,
                journalsFrom: nextJournalsFrom,
                read: [...read].filter(([, time]) => time >= nextIssuesFrom),
                returned: [...returned].filter(
                    ([, time]) => time >= nextJournalsFrom,
                ),
            }),
            hasMore,
        },
    };
};
