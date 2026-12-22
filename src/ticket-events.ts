import {
    type EventResult,
    EventsError,
    EventsExtension,
} from "@modelcontextprotocol/server/ext/events";

import type { Config } from "./config.js";
import {
    type Check,
    type EventPage,
    checkMatched,
    checkUpdated,
    matchedDataSchema,
    updatedDataSchema,
} from "./events/check.js";
import {
    type IssueFilter,
    issueFilterSchema,
    updatedFilterSchema,
} from "./events/filter.js";
import { RedmineClient } from "./redmine.js";
import { retryDelay } from "./watch.js";

const INTERVAL_MS = 60_000;
/** The SDK's timers can fire just before a check is due. */
const EARLY_MS = 1_000;
const MAX_FILTERS = 10;
const MAX_PAGES = 10;

/** Shared by everything in the process that checks Redmine in the background. */
interface Pace {
    /** Settles when every check asked for so far is done. */
    queue: Promise<unknown>;
    failures: number;
    pausedUntil: number;
}

/** What the last checks for one filter found. */
interface Feed<Data> {
    nextAt: number;
    /** Where the last check ended. New subscriptions start here. */
    head: string | null;
    /** Results by the cursor they started from, for subscriptions behind `head`. */
    pages: Map<string, EventPage<Data>>;
    /** A cursor that had to wait. It goes next, so that no subscription starves. */
    waiting: string | null;
    /** Why Redmine can't be checked with this filter. */
    refusal: EventsError | null;
}

interface Subscriber {
    signal: AbortSignal;
    maxEvents?: number;
}

/**
 * Wraps a check so that subscriptions to the same filter share its results, and
 * Redmine is asked at most once a minute per filter whatever the clients do.
 */
function shareChecks<Data>(
    client: RedmineClient,
    pace: Pace,
    check: Check<Data>,
) {
    const feeds = new Map<string, Feed<Data>>();

    async function read(
        filter: IssueFilter,
        cursor: string | null,
        maxEvents: number | undefined,
    ): Promise<EventResult<Data>> {
        const now = Date.now();
        for (const [key, { nextAt }] of feeds) {
            if (now >= Math.max(nextAt, pace.pausedUntil) + INTERVAL_MS) {
                feeds.delete(key);
            }
        }
        const key = JSON.stringify(filter);
        const feed = feeds.get(key);

        if (feed?.refusal && now < feed.nextAt) {
            throw feed.refusal;
        }
        if (cursor === null && feed && feed.head !== null) {
            return { events: [], cursor: feed.head };
        }
        const page = cursor === null ? undefined : feed?.pages.get(cursor);
        if (page && page.events.length <= (maxEvents ?? Infinity)) {
            return { events: page.events, cursor: page.cursor };
        }

        const waitMs = Math.max(pace.pausedUntil, feed?.nextAt ?? 0) - now;
        const isOthersTurn = feed?.waiting != null && feed.waiting !== cursor;
        if (waitMs > EARLY_MS || isOthersTurn) {
            if (cursor === null) {
                throw new Error(
                    `Redmine is unavailable. Next check in ${Math.ceil(waitMs / 1000)}s.`,
                );
            }
            if (feed) {
                feed.waiting ??= cursor;
            }
            return {
                events: [],
                cursor,
                nextPollMs: Math.max(INTERVAL_MS, waitMs),
            };
        }
        if (!feed && feeds.size >= MAX_FILTERS) {
            throw new EventsError(
                "resourceExhausted",
                `This server already watches ${MAX_FILTERS} filters for this event type. Stop another subscription and try again in two minutes.`,
            );
        }
        if (waitMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, waitMs));
        }

        const result = await check({ client, maxEvents }, filter, cursor);
        if (result.success) {
            pace.failures = 0;
            const { events, cursor: head } = result.value;
            const pages = feed?.pages ?? new Map<string, EventPage<Data>>();
            if (cursor !== null) {
                pages.set(cursor, result.value);
            }
            // Finding nothing new can leave the cursor as it was.
            pages.delete(head);
            if (pages.size > MAX_PAGES) {
                const [oldest] = pages.keys();
                pages.delete(oldest);
            }
            feeds.set(key, {
                nextAt: Date.now() + INTERVAL_MS,
                head,
                pages,
                waiting: null,
                refusal: null,
            });
            // `hasMore` would make the SDK check again at once. The rest waits
            // for the next check instead.
            return { events, cursor: head };
        }

        const { error } = result;
        switch (error.kind) {
            case "invalid-cursor":
                return {
                    ...(await read(filter, null, maxEvents)),
                    truncated: true,
                };
            case "unavailable": {
                pace.failures += 1;
                const delay = retryDelay(
                    pace.failures,
                    error.retryAfterMs,
                    INTERVAL_MS,
                );
                pace.pausedUntil = Date.now() + delay;
                throw new Error(
                    `${error.message}. Next check in ${Math.round(delay / 1000)}s.`,
                );
            }
            case "too-many-matches":
            case "rejected": {
                // The SDK ends a push subscription on this kind, not on the
                // closer-sounding `invalidParams` or `resourceExhausted`.
                const refusal = new EventsError("forbidden", error.message);
                feeds.set(key, {
                    nextAt: Date.now() + INTERVAL_MS,
                    head: null,
                    pages: new Map(),
                    waiting: null,
                    refusal,
                });
                throw refusal;
            }
        }
    }

    return (
        { signal, maxEvents }: Subscriber,
        filter: IssueFilter,
        cursor: string | null,
    ): Promise<EventResult<Data>> => {
        const result = pace.queue.then(() => {
            signal.throwIfAborted();
            return read(filter, cursor, maxEvents);
        });
        pace.queue = result.catch(() => undefined);
        return result;
    };
}

/**
 * The `issue.matched` and `issue.updated` MCP events, for `createServer`'s
 * `extensions`. Use one per process: subscriptions share their requests to
 * Redmine only within it.
 *
 * A subscription without a cursor starts from now, or from the last check if
 * that filter is already being watched.
 */
export function createTicketEvents(config: Config): EventsExtension {
    const client = new RedmineClient(config);
    const pace: Pace = {
        queue: Promise.resolve(),
        failures: 0,
        pausedUntil: 0,
    };
    const events = new EventsExtension({
        checkIntervalMs: INTERVAL_MS,
        defaultNextPollMs: INTERVAL_MS,
    });

    events.registerEvent("issue.matched", {
        description:
            "A Redmine issue starts matching the filters. It fires again only if the issue leaves the filters and comes back. Without statusId only open issues match. Issues that already match are not sent: list them with list-issues after subscribing.",
        inputSchema: issueFilterSchema,
        payloadSchema: matchedDataSchema,
        check: shareChecks(client, pace, checkMatched),
    });
    events.registerEvent("issue.updated", {
        description:
            "A Redmine issue that matches the filters gets a journal entry, such as a note or a changed field. Without statusId issues in every status match. queryId is not supported.",
        inputSchema: updatedFilterSchema,
        payloadSchema: updatedDataSchema,
        check: shareChecks(client, pace, checkUpdated),
    });
    return events;
}
