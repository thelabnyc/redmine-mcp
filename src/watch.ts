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
import {
    type IssueFilter,
    issueFilterSchema,
    updatedFilterSchema,
} from "./events/filter.js";
import { RedmineClient } from "./redmine.js";
import { parseIssueId, parseNumericId } from "./tools/utils.js";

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
  --status <id|open|closed|'*'>
                               status; without it issue.matched watches open
                               tickets and issue.updated watches all of them
  --assignee <id|me>           assignee user ID, or me
  --parent <id>                parent ticket ID
  --tag <name>                 one tag (redmine_tagging plugin)
  --custom-field <id>=<value>  custom field value; repeat for other field IDs
  --query <id>                 saved query of up to 100 tickets; only for
                               issue.matched, and combines only with --project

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
    const id = parseNumericId(value, "ID");
    return id.success ? id.numericId : value;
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

const filterFlags: Record<keyof IssueFilter, [flag: string, expected: string]> =
    {
        issueIds: ["--issue", "a ticket ID"],
        projectId: ["--project", "a project ID or identifier"],
        trackerId: ["--tracker", "a numeric ID"],
        statusId: ["--status", "a numeric ID, open, closed or '*'"],
        assignedToId: ["--assignee", "a numeric ID or me"],
        parentId: ["--parent", "a numeric ID"],
        tag: ["--tag", "one tag, without spaces, commas, quotes or #"],
        customFields: ["--custom-field", "<id>=<value> with a numeric ID"],
        queryId: ["--query", "a numeric ID"],
    };

function describeFilterError({
    code,
    path,
    message,
}: z.core.$ZodIssue): string {
    const [, [flag, expected]] = Object.entries(filterFlags).find(
        ([key]) => key === path[0],
    ) ?? ["", ["filters", "valid filters"]];
    return `${flag}: ${code === "custom" ? message : `expected ${expected}`}`;
}

export function parseWatchArgs(args: string[]): WatchArgs {
    // Without `multiple`, a repeated flag would silently replace the first one.
    const text = { type: "string", multiple: true } as const;
    let parsed;
    try {
        parsed = parseArgs({
            args,
            allowPositionals: true,
            options: {
                "issue": text,
                "project": text,
                "tracker": text,
                "status": text,
                "assignee": text,
                "parent": text,
                "tag": text,
                "custom-field": text,
                "query": text,
                "interval": text,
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
    for (const [name, given] of Object.entries(values)) {
        if (!Array.isArray(given)) {
            continue;
        }
        if (given.includes("")) {
            return { kind: "invalid", message: `--${name} needs a value` };
        }
        if (given.length > 1 && name !== "issue" && name !== "custom-field") {
            return {
                kind: "invalid",
                message: `--${name} can only be given once`,
            };
        }
    }

    const interval = intervalSchema.safeParse(
        values.interval?.[0] ?? MIN_INTERVAL_S,
    );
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
        projectId: values.project?.map(idOrText)[0],
        trackerId: values.tracker?.map(idOrText)[0],
        statusId: values.status?.map(idOrText)[0],
        assignedToId: values.assignee?.map(idOrText)[0],
        parentId: values.parent?.map(idOrText)[0],
        tag: values.tag?.[0],
        customFields: values["custom-field"]?.map(parseCustomField),
        queryId: values.query?.map(idOrText)[0],
    };
    const filterSchema =
        eventType === "issue.updated" ? updatedFilterSchema : issueFilterSchema;
    const filter = filterSchema.safeParse(
        Object.fromEntries(
            Object.entries(flags).filter(([, value]) => value !== undefined),
        ),
    );
    if (!filter.success) {
        return {
            kind: "invalid",
            message: [
                ...new Set(filter.error.issues.map(describeFilterError)),
            ].join("\n"),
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

/** Up to a tenth longer, so that several watchers spread out. */
function jitter(ms: number): number {
    return Math.round(ms * (1 + Math.random() / 10));
}

export function retryDelay(
    failures: number,
    retryAfterMs: number | null,
    intervalMs: number,
): number {
    const delay =
        retryAfterMs === null
            ? Math.min(jitter(intervalMs * 2 ** (failures - 1)), MAX_BACKOFF_MS)
            : Math.min(jitter(retryAfterMs), MAX_INTERVAL_S * 1000);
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
        if (printed.size > MAX_REMEMBERED_EVENTS) {
            const [oldest] = printed;
            printed.delete(oldest);
        }
        await print(`${JSON.stringify({ name, ...event })}\n`);
    };

    for (;;) {
        const result = await check(
            { client, maxEvents: MAX_EVENTS_PER_CHECK },
            filter,
            cursor,
        );
        if (result.success) {
            for (const event of result.value.events) {
                await printOnce(event);
            }
            cursor = result.value.cursor;
        }
        const error = result.success ? result.value.unavailable : result.error;
        if (error === undefined) {
            failures = 0;
            await wait(jitter(intervalMs));
        } else if (error.kind === "unavailable") {
            failures += 1;
            const delay = retryDelay(failures, error.retryAfterMs, intervalMs);
            log(
                `${error.message}. Next check in ${Math.round(delay / 1000)}s.`,
            );
            await wait(delay);
        } else {
            return error;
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
        const url = URL.parse(config.redmineUrl);
        if (
            !url ||
            !["http:", "https:"].includes(url.protocol) ||
            url.username ||
            url.password ||
            /[?#]/.test(config.redmineUrl)
        ) {
            throw new Error(
                "REDMINE_URL must be an http or https URL without a user name, password, query or fragment",
            );
        }
        if (!/^[\x20-\x7e\x80-\xff]+$/.test(config.redmineApiKey)) {
            throw new Error(
                "REDMINE_API_KEY has characters that can't go in a request header",
            );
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
