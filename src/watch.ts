import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import * as z from "zod";

import { getConfig } from "./config.js";
import {
    type Check,
    type CheckError,
    REPORT_CURRENT_MATCHES,
    type TicketEvent,
    checkMatched,
    checkUpdated,
} from "./events/check.js";
import { type IssueFilter, issueFilterSchema } from "./events/filter.js";
import { RedmineClient } from "./redmine.js";
import { parseIssueId } from "./tools/utils.js";

const MIN_INTERVAL_S = 60;
const MAX_INTERVAL_S = 24 * 60 * 60;
const MAX_BACKOFF_MS = 15 * 60_000;
const MAX_EVENTS_PER_CHECK = 500;
const MAX_REMEMBERED_EVENTS = 10_000;

const USAGE = `Usage: redmine-mcp watch <event type> [filters]

Prints one line of JSON for each ticket event, until stopped.

Event types:
  issue.matched  a ticket starts matching the filters; current matches come first
  issue.updated  a matching ticket gets a journal entry, starting from now

Filters:
  --issue <id>                 ticket ID; repeat for more than one
  --project <id|identifier>    project
  --tracker <id>               tracker ID
  --status <id|open|closed|*>  status; without it issue.matched watches open
                               tickets and issue.updated watches all of them
  --assignee <id|me>           assignee user ID, or me
  --parent <id>                parent ticket ID
  --tag <name>                 one tag (redmine_tagging plugin)
  --custom-field <id>=<value>  custom field value; repeat for more than one
  --query <id>                 saved query; combines only with --project

Options:
  --interval <seconds>         time between checks, ${MIN_INTERVAL_S} or more (default ${MIN_INTERVAL_S})
`;

const EVENT_TYPES = ["issue.matched", "issue.updated"] as const;

type EventType = (typeof EVENT_TYPES)[number];

type WatchArgs =
    | {
          kind: "watch";
          eventType: EventType;
          filter: IssueFilter;
          intervalMs: number;
      }
    | { kind: "help" }
    | { kind: "invalid"; message: string };

const intervalSchema = z.coerce
    .number()
    .int()
    .min(MIN_INTERVAL_S)
    .max(MAX_INTERVAL_S);

function idOrText(value: string): number | string {
    return /^[1-9]\d*$/.test(value) ? Number(value) : value;
}

function parseCustomField(field: string): {
    id: number | string;
    value?: string;
} {
    const match = /^([^=]+)=(.+)$/s.exec(field);
    return match
        ? { id: idOrText(match[1]), value: match[2] }
        : { id: idOrText(field) };
}

const filterFlags = {
    issueIds: "--issue",
    projectId: "--project",
    trackerId: "--tracker",
    statusId: "--status",
    assignedToId: "--assignee",
    parentId: "--parent",
    tag: "--tag",
    customFields: "--custom-field",
    queryId: "--query",
} satisfies Record<keyof IssueFilter, string>;

function flagFor(key: PropertyKey | undefined): string {
    return (
        Object.entries(filterFlags).find(([name]) => name === key)?.[1] ??
        "filters"
    );
}

export function parseWatchArgs(args: string[]): WatchArgs {
    const text = { type: "string" } as const;
    const list = { type: "string", multiple: true } as const;
    let parsed;
    try {
        parsed = parseArgs({
            args,
            allowPositionals: true,
            options: {
                "issue": list,
                "project": text,
                "tracker": text,
                "status": text,
                "assignee": text,
                "parent": text,
                "tag": text,
                "custom-field": list,
                "query": text,
                "interval": { type: "string", default: String(MIN_INTERVAL_S) },
                "help": { type: "boolean", short: "h" },
            },
        });
    } catch (error) {
        return {
            kind: "invalid",
            message: error instanceof Error ? error.message : String(error),
        };
    }

    const { values, positionals } = parsed;
    if (values.help) {
        return { kind: "help" };
    }
    const eventType = EVENT_TYPES.find((name) => name === positionals[0]);
    if (eventType === undefined || positionals.length > 1) {
        return {
            kind: "invalid",
            message: `Expected one event type, ${EVENT_TYPES.join(" or ")}`,
        };
    }

    // Redmine ignores an empty filter, so `--project "$UNSET"` would watch everything.
    const empty = Object.entries(values).find(([, value]) => value === "");
    if (empty) {
        return { kind: "invalid", message: `--${empty[0]} needs a value` };
    }

    const interval = intervalSchema.safeParse(values.interval);
    if (!interval.success) {
        return {
            kind: "invalid",
            message: `--interval must be a whole number of seconds from ${MIN_INTERVAL_S} to ${MAX_INTERVAL_S}`,
        };
    }

    for (const issueId of values.issue ?? []) {
        const issue = parseIssueId(issueId);
        if (!issue.success) {
            return { kind: "invalid", message: `--issue: ${issue.error}` };
        }
    }

    const flags = {
        issueIds: values.issue,
        projectId: values.project && idOrText(values.project),
        trackerId: values.tracker && idOrText(values.tracker),
        statusId: values.status && idOrText(values.status),
        assignedToId: values.assignee && idOrText(values.assignee),
        parentId: values.parent && idOrText(values.parent),
        tag: values.tag,
        customFields: values["custom-field"]?.map(parseCustomField),
        queryId: values.query && idOrText(values.query),
    };
    const filter = issueFilterSchema.safeParse(
        Object.fromEntries(
            Object.entries(flags).filter(([, value]) => value !== undefined),
        ),
    );
    if (!filter.success) {
        return {
            kind: "invalid",
            message: filter.error.issues
                .map(
                    ({ code, path, message }) =>
                        `${flagFor(path[0])}: ${code === "invalid_union" ? "Not one of the accepted values" : message}`,
                )
                .join("\n"),
        };
    }
    return {
        kind: "watch",
        eventType,
        filter: filter.data,
        intervalMs: interval.data * 1000,
    };
}

interface WatchOptions {
    client: RedmineClient;
    filter: IssueFilter;
    intervalMs: number;
    /** Resolves once the line has been written. */
    print: (line: string) => Promise<void>;
    log: (message: string) => void;
    wait?: (ms: number) => Promise<unknown>;
}

function retryDelay(
    failures: number,
    retryAfterMs: number | null,
    intervalMs: number,
): number {
    const delay =
        retryAfterMs === null
            ? Math.min(intervalMs * 2 ** (failures - 1), MAX_BACKOFF_MS)
            : Math.min(retryAfterMs, MAX_INTERVAL_S * 1000);
    return Math.max(delay, intervalMs);
}

/** Checks for events until an error that retrying can't fix, and returns it. */
async function watchWith<Data>(
    name: EventType,
    check: Check<Data>,
    start: string | null,
    { client, filter, intervalMs, print, log, wait = sleep }: WatchOptions,
): Promise<CheckError> {
    const printed = new Set<string>();
    let cursor = start;
    let failures = 0;

    const printOnce = async (event: TicketEvent<Data>) => {
        if (printed.has(event.eventId)) {
            return;
        }
        printed.add(event.eventId);
        for (const oldest of printed) {
            if (printed.size <= MAX_REMEMBERED_EVENTS) {
                break;
            }
            printed.delete(oldest);
        }
        await print(`${JSON.stringify({ name, ...event })}\n`);
    };

    // Up to a tenth longer, so that several watchers spread out.
    const pause = (ms: number) =>
        wait(Math.round(ms * (1 + Math.random() / 10)));

    for (;;) {
        const result = await check(
            { client, maxEvents: MAX_EVENTS_PER_CHECK },
            filter,
            cursor,
        );
        if (result.success) {
            failures = 0;
            for (const event of result.value.events) {
                await printOnce(event);
            }
            cursor = result.value.cursor;
            await pause(intervalMs);
        } else if (result.error.kind === "unavailable") {
            failures += 1;
            const delay = retryDelay(
                failures,
                result.error.retryAfterMs,
                intervalMs,
            );
            log(`${result.error.message}. Next check in ${delay / 1000}s.`);
            await pause(delay);
        } else {
            return result.error;
        }
    }
}

export function watch(
    eventType: EventType,
    options: WatchOptions,
): Promise<CheckError> {
    switch (eventType) {
        case "issue.matched":
            return watchWith(
                eventType,
                checkMatched,
                REPORT_CURRENT_MATCHES,
                options,
            );
        case "issue.updated":
            return watchWith(eventType, checkUpdated, null, options);
    }
}

/** Runs `redmine-mcp watch` and returns the exit code. */
export async function runWatch(args: string[]): Promise<number> {
    const parsed = parseWatchArgs(args);
    if (parsed.kind === "help") {
        process.stdout.write(USAGE);
        return 0;
    }
    if (parsed.kind === "invalid") {
        console.error(`${parsed.message}\n\n${USAGE}`);
        return 2;
    }

    let client;
    try {
        const config = getConfig();
        if (!URL.canParse(config.redmineUrl)) {
            throw new Error("REDMINE_URL is not a valid URL");
        }
        client = new RedmineClient(config);
    } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        return 2;
    }

    process.on("SIGINT", () => process.exit(0));
    process.on("SIGTERM", () => process.exit(0));
    process.stdout.on("error", (error: NodeJS.ErrnoException) => {
        // A socket reports a reader that went away as one of the last two.
        if (["EPIPE", "ECONNRESET", "ENOTCONN"].includes(error.code ?? "")) {
            process.exit(0);
        }
        console.error(`Could not write to stdout: ${error.message}`);
        process.exit(1);
    });

    const error = await watch(parsed.eventType, {
        client,
        filter: parsed.filter,
        intervalMs: parsed.intervalMs,
        print: (line) =>
            new Promise((resolve) => {
                process.stdout.write(line, () => {
                    resolve();
                });
            }),
        log: console.error,
    });
    console.error(error.message);
    return 1;
}
