import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeRedmine, at } from "../events/__tests__/fake-redmine.js";
import { parseWatchArgs, runWatch, watch } from "../watch.js";

describe("parseWatchArgs", () => {
    it("reads every filter", () => {
        expect(
            parseWatchArgs([
                "issue.matched",
                "--issue=#12",
                "--issue=13",
                "--project=my-app",
                "--tracker=1",
                "--status=*",
                "--assignee=me",
                "--parent=4",
                "--tag=recurring",
                "--custom-field=7=a=b",
                "--custom-field=8=High",
            ]),
        ).toEqual({
            kind: "watch",
            eventType: "issue.matched",
            filter: {
                issueIds: ["#12", "13"],
                projectId: "my-app",
                trackerId: 1,
                statusId: "*",
                assignedToId: "me",
                parentId: 4,
                tag: "recurring",
                customFields: [
                    { id: 7, value: "a=b" },
                    { id: 8, value: "High" },
                ],
            },
            intervalMs: 60_000,
        });
    });

    it("reads a saved query with its project", () => {
        expect(
            parseWatchArgs([
                "issue.matched",
                "--query=3",
                "--project=154",
                "--interval=300",
            ]),
        ).toEqual({
            kind: "watch",
            eventType: "issue.matched",
            filter: { queryId: 3, projectId: 154 },
            intervalMs: 300_000,
        });
    });

    it.each([
        [[], "Expected one event type"],
        [["issue.deleted"], "Expected one event type"],
        [["issue.matched", "issue.updated"], "Expected one event type"],
        [["issue.matched", "--colour=red"], "--colour"],
        [["issue.matched", "--issue=abc"], "--issue"],
        [
            ["issue.matched", "--project="],
            "--project: expected a project ID or identifier",
        ],
        [
            ["issue.matched", "--tracker=bug"],
            "--tracker: expected a numeric ID",
        ],
        [
            ["issue.matched", "--status=review"],
            "--status: expected a numeric ID, open, closed or '*'",
        ],
        [
            ["issue.matched", "--assignee=0"],
            "--assignee: expected a numeric ID or me",
        ],
        [["issue.matched", "--parent=1.5"], "--parent: expected a numeric ID"],
        [["issue.matched", "--tag=two words"], "--tag: expected one tag"],
        ...["7", "7=", "x=1", "x"].map((field): [string[], string] => [
            ["issue.matched", `--custom-field=${field}`],
            "--custom-field: expected <id>=<value> with a numeric ID",
        ]),
        [
            ["issue.matched", "--custom-field=7=a", "--custom-field=7=b"],
            "--custom-field: Each custom field ID can only be given once",
        ],
        [
            ["issue.matched", "--tag=one", "--tag=two"],
            "--tag can only be given once",
        ],
        [
            ["issue.matched", "--interval=60", "--interval=90"],
            "--interval can only be given once",
        ],
        [["issue.matched", "--query=3", "--status=2"], "--query"],
        [
            ["issue.updated", "--query=3"],
            "--query: A saved query only works with issue.matched",
        ],
        [["issue.matched", "--tracker=9007199254740993"], "--tracker"],
        [["issue.matched", "--custom-field=9007199254740993=1"], "--custom"],
        [["issue.matched", "--interval=59"], "--interval"],
        [["issue.matched", "--interval=1m"], "--interval"],
        [["issue.matched", "--interval=90000"], "--interval"],
    ])("refuses %j", (args, message) => {
        const parsed = parseWatchArgs(args);

        expect(parsed.kind).toBe("invalid");
        expect(parsed).toHaveProperty(
            "message",
            expect.stringContaining(message),
        );
    });

    it("offers help", () => {
        expect(parseWatchArgs(["--help"])).toEqual({ kind: "help" });
    });
});

describe("runWatch", () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    it.each([
        "not a url",
        "ftp://redmine.example",
        "https://user@redmine.example",
        "https://user:secret@redmine.example",
        "https://redmine.example/issues?key=secret",
        "https://redmine.example?",
        "https://redmine.example/#issues",
    ])("refuses REDMINE_URL %s without printing it", async (url) => {
        vi.stubEnv("REDMINE_URL", url);
        vi.stubEnv("REDMINE_API_KEY", "test-api-key");
        const log = vi.spyOn(console, "error").mockReturnValue();

        expect(await runWatch(["issue.matched"])).toBe(2);
        expect(log.mock.calls).toEqual([
            [
                "REDMINE_URL must be an http or https URL without a user name, password, query or fragment",
            ],
        ]);
    });

    it("refuses an API key that can't be sent, without printing it", async () => {
        vi.stubEnv("REDMINE_URL", "https://redmine.example/subpath");
        vi.stubEnv("REDMINE_API_KEY", "secret\nkey");
        const log = vi.spyOn(console, "error").mockReturnValue();

        expect(await runWatch(["issue.matched"])).toBe(2);
        expect(log.mock.calls).toEqual([
            [
                "REDMINE_API_KEY has characters that can't go in a request header",
            ],
        ]);
    });
});

describe("runWatch requests", () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("sends the trimmed URL and API key", async () => {
        const fetched = vi.fn((_url: string, _init: RequestInit) =>
            Promise.resolve(new Response("", { status: 401 })),
        );
        vi.stubGlobal("fetch", fetched);
        vi.stubEnv("REDMINE_URL", " https://redmine.example/sub/ ");
        vi.stubEnv("REDMINE_API_KEY", "\xa0key\n");
        vi.spyOn(console, "error").mockReturnValue();

        expect(await runWatch(["issue.updated"])).toBe(1);
        const [url, init] = fetched.mock.calls[0];
        expect(new URL(url).pathname).toBe("/sub/issues.json");
        expect(init.headers).toMatchObject({ "X-Redmine-API-Key": "key" });
    });
});

describe("watch", () => {
    let redmine: FakeRedmine;

    beforeEach(() => {
        redmine = new FakeRedmine();
        vi.spyOn(Math, "random").mockReturnValue(0);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    /** Runs each step in place of a wait, then ends the watch with a 401. */
    async function run(
        eventType: "issue.matched" | "issue.updated",
        steps: Array<() => void>,
        intervalMs = 60_000,
    ) {
        const lines: string[] = [];
        const logs: string[] = [];
        const waits: number[] = [];
        const remaining = [...steps];
        const error = await watch(eventType, {
            client: redmine.client,
            filter: {},
            intervalMs,
            print: (line) => {
                lines.push(line);
                return Promise.resolve();
            },
            log: (message) => logs.push(message),
            wait: (ms) => {
                waits.push(ms);
                redmine.now += ms / 1000;
                const step = remaining.shift();
                if (step) {
                    step();
                } else {
                    redmine.onRequest = () => 401;
                }
                return Promise.resolve();
            },
        });
        const eventIds = lines.map(
            (line) => (JSON.parse(line) as { eventId: string }).eventId,
        );
        return { error, lines, eventIds, logs, waits };
    }

    it("prints current matches, then new ones, one line each", async () => {
        redmine.add(1, 0);

        const { error, lines, eventIds, waits } = await run("issue.matched", [
            () => {
                redmine.add(2, 10, { subject: "Two\nlines" });
            },
        ]);

        expect(eventIds).toEqual([`1:${at(0)}`, `2:${at(10)}`]);
        expect(lines.every((line) => /^[^\n]+\n$/.test(line))).toBe(true);
        expect(JSON.parse(lines[1])).toMatchObject({
            name: "issue.matched",
            timestamp: at(10),
            data: { issueId: 2 },
        });
        expect(waits).toEqual([60_000, 60_000]);
        expect(error).toMatchObject({ kind: "rejected", status: 401 });
    });

    it("prints updates made after it started", async () => {
        redmine.add(1, 0);
        redmine.update(1, 10);
        redmine.now = 15;

        const { eventIds } = await run("issue.updated", [
            () => {
                redmine.update(1, 200);
            },
        ]);

        expect(eventIds).toEqual(["2"]);
    });

    it("does not repeat an unchanged ticket that was missing from one check", async () => {
        redmine.add(1, 0);
        const issue = redmine.issues.get(1);

        const { eventIds } = await run("issue.matched", [
            () => {
                redmine.issues.delete(1);
            },
            () => {
                if (issue) {
                    redmine.issues.set(1, issue);
                }
            },
        ]);

        expect(eventIds).toEqual([`1:${at(0)}`]);
    });

    it("backs off on errors and carries on from the same cursor", async () => {
        redmine.add(1, 0);
        const fail = () => {
            redmine.onRequest = () => 503;
        };

        const { eventIds, logs, waits } = await run("issue.updated", [
            () => {
                redmine.update(1, 10);
                fail();
            },
            ...Array.from({ length: 5 }, () => fail),
            () => {
                redmine.onRequest = () => undefined;
            },
        ]);

        expect(eventIds).toEqual(["1"]);
        expect(logs).toHaveLength(6);
        expect(waits.map((ms) => ms / 60_000)).toEqual([
            1, 1, 2, 4, 8, 15, 15, 1,
        ]);
        // One per check: start, six failures, the ticket list and the 401, plus one journal read.
        expect(redmine.requests).toHaveLength(10);
    });

    it.each([
        ["300", 300_000],
        ["1", 60_000],
        ["1000000", 86_400_000],
    ])("waits for a Retry-After of %s seconds", async (retryAfter, wait) => {
        redmine.failureHeaders = { "Retry-After": retryAfter };

        const { waits } = await run("issue.matched", [
            () => {
                redmine.onRequest = () => 429;
            },
            () => {
                redmine.onRequest = () => undefined;
            },
        ]);

        expect(waits).toEqual([60_000, wait, 60_000]);
    });

    it("prints what it read before a 429, then waits for Retry-After", async () => {
        redmine.add(1, 0);
        redmine.add(2, 0);
        redmine.failureHeaders = { "Retry-After": "300" };

        const { eventIds, logs, waits } = await run("issue.updated", [
            () => {
                redmine.update(1, 10);
                redmine.update(2, 10);
                redmine.onRequest = (url) =>
                    url.pathname === "/issues/2.json" ? 429 : undefined;
            },
            () => {
                redmine.onRequest = () => undefined;
            },
        ]);

        expect(eventIds).toEqual(["1", "2"]);
        expect(logs).toHaveLength(1);
        expect(waits).toEqual([60_000, 300_000, 60_000]);
    });

    it("never waits less than the interval, and up to a tenth longer", async () => {
        vi.mocked(Math.random).mockReturnValue(0.5);

        const { waits } = await run(
            "issue.matched",
            [
                () => {
                    redmine.onRequest = () => 500;
                },
            ],
            3_600_000,
        );

        expect(waits).toEqual([3_780_000, 3_600_000]);
    });

    it("keeps the jitter within the longest wait after an error", async () => {
        vi.mocked(Math.random).mockReturnValue(0.5);

        const { waits } = await run(
            "issue.matched",
            Array.from({ length: 5 }, () => () => {
                redmine.onRequest = () => 500;
            }),
        );

        expect(waits).toEqual([
            63_000, 63_000, 126_000, 252_000, 504_000, 900_000,
        ]);
    });

    it("does not check while a line is still being written", async () => {
        redmine.add(1, 0);
        let finish = () => {};
        const printing = new Promise<void>((resolve) => {
            finish = resolve;
        });
        let started = () => {};
        const printed = new Promise<void>((resolve) => {
            started = resolve;
        });

        const watching = watch("issue.matched", {
            client: redmine.client,
            filter: {},
            intervalMs: 60_000,
            print: () => {
                started();
                return printing;
            },
            log: () => {},
            wait: () => {
                redmine.onRequest = () => 401;
                return Promise.resolve();
            },
        });
        await printed;
        expect(redmine.requests).toHaveLength(1);

        finish();
        await watching;
        expect(redmine.requests).toHaveLength(2);
    });

    it("stops when listing fails for a reason that won't pass", async () => {
        redmine.add(1, 0);
        const failure = new Error("The tag filter was ignored");

        const { error, lines, waits } = await run("issue.matched", [
            () => {
                vi.spyOn(redmine.client, "listIssues").mockRejectedValue(
                    failure,
                );
            },
        ]);

        expect(error.message).toBe(failure.message);
        expect(lines).toHaveLength(1);
        expect(waits).toHaveLength(1);
    });

    it("stops when the filter matches too many tickets", async () => {
        for (let id = 1; id <= 501; id += 1) {
            redmine.add(id, 0);
        }

        const { error, lines } = await run("issue.matched", []);

        expect(error.kind).toBe("too-many-matches");
        expect(lines).toEqual([]);
    });
});
