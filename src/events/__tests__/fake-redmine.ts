import { vi } from "vitest";

import {
    RedmineClient,
    type RedmineIssue,
    type RedmineJournal,
} from "../../redmine.js";

export const OPEN = { id: 1, name: "New" };
export const REVIEW = { id: 2, name: "Ready for Review" };
export const CLOSED = { id: 5, name: "Closed" };

const START = Date.parse("2026-01-05T12:00:00Z");

/** A Redmine time, in seconds from an arbitrary start. */
export function at(seconds: number): string {
    return new Date(START + seconds * 1000).toISOString().replace(".000Z", "Z");
}

/** Answers the ticket requests the way Redmine does, quirks included. */
export class FakeRedmine {
    readonly issues = new Map<number, RedmineIssue>();
    readonly requests: URL[] = [];
    /** Redmine's clock, in the same seconds as `at`. */
    now = 0;
    /** Runs before each answer. Return a status to fail the request with it. */
    onRequest: (url: URL) => number | undefined = () => undefined;
    /** Sent with every failure. */
    failureHeaders: Record<string, string> = {};
    readonly client = new RedmineClient({
        redmineUrl: "https://redmine.example",
        redmineApiKey: "test-api-key",
        fileRoot: "/",
        maxUploadBytes: 1,
    });

    private nextJournalId = 1;
    /** Order of the updates, as Redmine sorts by a finer time than it returns. */
    private readonly touched = new Map<number, number>();
    private touches = 0;

    constructor() {
        vi.stubGlobal("fetch", (url: string) =>
            Promise.resolve(this.respond(new URL(url))),
        );
    }

    add(id: number, seconds: number, fields: Partial<RedmineIssue> = {}): void {
        this.now = Math.max(this.now, seconds);
        this.touch(id);
        this.issues.set(id, {
            id,
            project: { id: 1, name: "Project" },
            tracker: { id: 1, name: "Bug" },
            status: OPEN,
            priority: { id: 2, name: "Normal" },
            author: { id: 1, name: "Author" },
            subject: `Ticket ${id}`,
            done_ratio: 0,
            created_on: at(seconds),
            updated_on: at(seconds),
            journals: [],
            ...fields,
        });
    }

    /** Changes a ticket and adds the journal entry for it. */
    update(
        id: number,
        seconds: number,
        fields: Partial<RedmineIssue> = {},
        journal: Partial<RedmineJournal> = {},
    ): number {
        const issue = this.issues.get(id);
        if (!issue) {
            throw new Error(`No ticket ${id}`);
        }
        const journalId = this.nextJournalId;
        this.nextJournalId += 1;
        this.touch(id);
        const updatedOn = at(seconds);
        this.now = Math.max(this.now, seconds);
        this.issues.set(id, {
            ...issue,
            ...fields,
            updated_on:
                updatedOn > issue.updated_on ? updatedOn : issue.updated_on,
            journals: [
                ...(issue.journals ?? []),
                {
                    id: journalId,
                    user: { id: 9, name: "Editor" },
                    notes: "",
                    created_on: updatedOn,
                    details: [],
                    ...journal,
                },
            ],
        });
        return journalId;
    }

    private touch(id: number): void {
        this.touches += 1;
        this.touched.set(id, this.touches);
    }

    private respond(url: URL): Response {
        this.requests.push(url);
        const status = this.onRequest(url);
        if (status !== undefined) {
            return new Response("", { status, headers: this.failureHeaders });
        }

        const single = /^\/issues\/(\d+)\.json$/.exec(url.pathname);
        if (single) {
            const issue = this.issues.get(Number(single[1]));
            return issue
                ? Response.json({ issue })
                : new Response("", { status: 404 });
        }

        const matches = this.list(url.searchParams);
        const offset = Number(url.searchParams.get("offset") ?? 0);
        const limit = Math.min(
            Number(url.searchParams.get("limit") ?? 25),
            100,
        );
        return Response.json(
            {
                issues: matches
                    .slice(offset, offset + limit)
                    .map(({ journals: _journals, ...issue }) => issue),
                total_count: matches.length,
                offset,
                limit,
            },
            { headers: { Date: new Date(at(this.now)).toUTCString() } },
        );
    }

    private list(params: URLSearchParams): RedmineIssue[] {
        const all = [...this.issues.values()];
        if (params.has("query_id")) {
            return all;
        }
        const status = params.get("status_id") ?? "open";
        const assignee = params.get("assigned_to_id");
        const updatedFrom = params.get("updated_on")?.replace(/^>=/, "");
        // An update late in the second before still counts.
        const earliest =
            updatedFrom === undefined ? 0 : Date.parse(updatedFrom) - 1000;
        const matches = all.filter(
            (issue) =>
                (status === "*" ||
                    (status === "open"
                        ? issue.status.id !== CLOSED.id
                        : String(issue.status.id) === status)) &&
                (assignee === null ||
                    String(issue.assigned_to?.id) === assignee) &&
                Date.parse(issue.updated_on) >= earliest,
        );
        matches.sort(
            (a, b) =>
                a.updated_on.localeCompare(b.updated_on) ||
                (this.touched.get(a.id) ?? 0) - (this.touched.get(b.id) ?? 0),
        );
        return params.get("sort") === "updated_on:asc"
            ? matches
            : matches.reverse();
    }
}
