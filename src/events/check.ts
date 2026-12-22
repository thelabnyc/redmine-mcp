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
const MAX_QUERY_MATCHES = 100;
const DEFAULT_MAX_EVENTS = 100;
const PAGE_SIZE = 100;
const NEWEST_FIRST = "updated_on:desc";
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
    /** Set if Redmine stopped answering part way. Wait before checking again. */
    unavailable?: Unavailable;
}

/** A 429, a 5xx or a network error: retry later from the same cursor. */
interface Unavailable {
    kind: "unavailable";
    message: string;
    retryAfterMs: number | null;
}

export type CheckError =
    | { kind: "invalid-cursor"; message: string }
    | { kind: "too-many-matches"; message: string }
    /** Repeating the request won't help. `status` is set if Redmine refused it. */
    | { kind: "rejected"; status: number | null; message: string }
    | Unavailable;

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
 * Requests go out one at a time. A check that finds nothing new makes one.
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
        client.listIssues(options, (date) => {
            respondedAt = Date.parse(date ?? "");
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

/**
 * Lists every ticket, latest update first unless a saved query has its own
 * order. A ticket that moves or leaves between two page requests can hide one,
 * so a changed total or a missing ticket is an error, to be tried again later.
 */
async function listAll(
    client: RedmineClient,
    filter: IssueFilter,
    maxMatches: number,
): Promise<Result<RedmineIssue[]>> {
    const issues = new Map<number, RedmineIssue>();
    let total = 0;

    for (let offset = 0; offset === 0 || offset < total; offset += PAGE_SIZE) {
        const page = await request(
            client.listIssues({
                ...filter,
                sort: NEWEST_FIRST,
                limit: PAGE_SIZE,
                offset,
            }),
        );
        if (!page.success) {
            return page;
        }
        const { issues: rows, total_count: count } = page.value;
        if (count > maxMatches) {
            return {
                success: false,
                error: {
                    kind: "too-many-matches",
                    message: `The filter matches ${count} tickets and the limit is ${maxMatches}. Narrow the filter.`,
                },
            };
        }
        if (offset > 0 && count !== total) {
            break;
        }
        total = count;
        for (const issue of rows) {
            issues.set(issue.id, issue);
        }
    }

    return issues.size === total
        ? { success: true, value: [...issues.values()] }
        : {
              success: false,
              error: {
                  kind: "unavailable",
                  message: "The list of tickets changed while it was read",
                  retryAfterMs: null,
              },
          };
}

interface ChangedTicket {
    id: number;
    updatedOn: number;
}

/**
 * Lists the tickets to read next, oldest update first, and stops once there are
 * enough for one check. Pages share a row: if it is gone, a ticket moved and may
 * hide another, so the rest is left for the next check.
 */
async function listChanged(
    client: RedmineClient,
    options: ListIssuesOptions,
    isUnread: (ticket: ChangedTicket) => boolean,
): Promise<
    Result<{ unread: ChangedTicket[]; isAll: boolean; respondedAt: number }>
> {
    const tickets: ChangedTicket[] = [];
    let respondedAt: number | null = null;

    for (;;) {
        const offset = Math.max(0, tickets.length - 1);
        const page = await listWithTime(client, {
            ...options,
            sort: "updated_on:asc",
            limit: PAGE_SIZE,
            offset,
        });
        if (!page.success) {
            return page;
        }
        respondedAt ??= page.value.respondedAt;

        const { issues: rows, total_count: total } = page.value;
        const last = tickets.pop();
        const moved = last !== undefined && rows.at(0)?.id !== last.id;
        if (moved) {
            tickets.push(last);
        } else {
            tickets.push(
                ...rows.map(({ id, updated_on }) => ({
                    id,
                    updatedOn: Date.parse(updated_on),
                })),
            );
        }

        const unread = tickets.filter(isUnread);
        const isAll = !moved && tickets.length >= total;
        if (moved || isAll || unread.length >= MAX_JOURNAL_READS) {
            return { success: true, value: { unread, isAll, respondedAt } };
        }
    }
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
 *
 * A saved query is limited to one page and always read in full, since it can
 * override the sort order that finds the newest match.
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

    const usesQuery = filter.queryId !== undefined;
    if (!usesQuery && previous !== null && previous.newest !== null) {
        const probe = await request(
            client.listIssues({
                ...filter,
                sort: NEWEST_FIRST,
                limit: 1,
            }),
        );
        if (!probe.success) {
            return probe;
        }
        const { issues, total_count: total } = probe.value;
        if (describeNewest(total, issues.at(0)) === previous.newest) {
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

    const listed = await listAll(
        client,
        filter,
        usesQuery ? MAX_QUERY_MATCHES : MAX_MATCHES,
    );
    if (!listed.success) {
        return listed;
    }
    // Redmine sorts by a finer time than it returns, so only its own order can
    // tell which ticket the next probe will find.
    const newest = listed.value.at(0);
    const issues = listed.value.toSorted((a, b) => a.id - b.id);

    const known = new Set(
        previous === null ? issues.map(({ id }) => id) : previous.matching,
    );
    const entered = issues.filter(({ id }) => !known.has(id));
    const returned = entered.slice(0, maxEvents);
    const stillMatching = issues.filter(({ id }) => known.has(id));
    const hasMore = returned.length < entered.length;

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
                newest: hasMore ? null : describeNewest(issues.length, newest),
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
 *
 * Takes a filter that `updatedFilterSchema` accepts.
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

    const options: ListIssuesOptions = {
        ...filter,
        statusId: filter.statusId ?? "*",
    };

    if (decoded === null) {
        const now = await listWithTime(client, { ...options, limit: 1 });
        if (!now.success) {
            return now;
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

    const cutoff = Math.floor(issuesFrom / 1000) * 1000;
    const listed = await listChanged(
        client,
        {
            ...options,
            updatedOn: `>=${new Date(cutoff).toISOString().replace(".000Z", "Z")}`,
        },
        // Redmine also returns updates from just before the cutoff.
        ({ id, updatedOn }) =>
            updatedOn >= cutoff && read.get(id) !== updatedOn,
    );
    if (!listed.success) {
        return listed;
    }
    const { unread, isAll, respondedAt } = listed.value;

    const events: Array<TicketEvent<UpdatedData>> = [];
    let hasMore = false;
    let unavailable: Unavailable | undefined;
    let done = 0;
    let doneUntil = issuesFrom;

    for (const { id, updatedOn } of unread.slice(0, MAX_JOURNAL_READS)) {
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
        } else if (response.error.kind === "unavailable" && done > 0) {
            // Keep what was read, or a rate limit would repeat it on every retry.
            unavailable = response.error;
            break;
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
    const isDone = isAll && done === unread.length;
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
            unavailable,
        },
    };
};
