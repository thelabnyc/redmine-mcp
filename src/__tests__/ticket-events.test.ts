import { createHash } from "node:crypto";

import {
    type EventSubscription,
    EventsClientExtension,
    type SubscribeOptions,
} from "@modelcontextprotocol/client/ext/events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";

import { getConfig } from "../config.js";
import { FakeRedmine, REVIEW, at } from "../events/__tests__/fake-redmine.js";
import {
    cleanupTestEnv,
    createLegacyTestClient,
    createModernTestClient,
    setupTestEnv,
} from "../test-utils.js";
import { createTicketEvents } from "../ticket-events.js";

const MATCHED = { name: "issue.matched", arguments: { statusId: REVIEW.id } };
const UPDATED = { name: "issue.updated", arguments: {} };

const pollResultSchema = z.object({
    events: z.array(z.unknown()),
    cursor: z.string(),
    nextPollMs: z.number(),
});

function collect(subscription: EventSubscription) {
    const issueIds: unknown[] = [];
    const done = (async () => {
        for await (const { data } of subscription) {
            issueIds.push(data.issueId);
        }
    })();
    // Tests that expect the subscription to end await `done` themselves.
    done.catch(() => undefined);
    return { issueIds, done };
}

describe("ticket events", { timeout: 30_000 }, () => {
    let redmine: FakeRedmine;
    let cleanups: Array<() => Promise<void>>;

    /** Seconds since the start of the test, as `at` takes them. */
    const now = () => (Date.now() - Date.parse(at(0))) / 1000;
    /** Goes in small steps, with time for the real I/O of the connection. */
    async function advance(seconds: number) {
        for (let left = seconds; left > 0; left -= 5) {
            await vi.advanceTimersByTimeAsync(Math.min(left, 5) * 1000);
            for (let turn = 0; turn < 10; turn += 1) {
                await new Promise((resolve) => setImmediate(resolve));
            }
        }
    }

    /** Connects a client to a new server process. */
    async function connect() {
        const events = new EventsClientExtension();
        const { client, cleanup } = await createModernTestClient(
            [createTicketEvents(getConfig())],
            [events],
        );
        cleanups.push(cleanup);
        return {
            client,
            events,
            subscribe: (options: SubscribeOptions) => events.subscribe(options),
        };
    }

    beforeEach(() => {
        vi.useFakeTimers({
            toFake: ["Date", "setTimeout", "clearTimeout"],
            now: Date.parse(at(0)),
        });
        vi.spyOn(Math, "random").mockReturnValue(0);
        // The SDK hashes each poll on a thread, which the fake clock can outrun.
        vi.spyOn(crypto.subtle, "digest").mockImplementation((_, data) => {
            const bytes = ArrayBuffer.isView(data)
                ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
                : new Uint8Array(data);
            const digest = createHash("sha256").update(bytes).digest();
            return Promise.resolve(new Uint8Array(digest).buffer);
        });
        setupTestEnv();
        redmine = new FakeRedmine();
        redmine.onRequest = () => {
            redmine.now = now();
            return undefined;
        };
        cleanups = [];
    });

    afterEach(async () => {
        for (const cleanup of cleanups) {
            await cleanup();
        }
        cleanupTestEnv();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("lists both event types", async () => {
        const { events } = await connect();

        const { events: types } = await events.list();
        expect(types.map(({ name, delivery }) => [name, delivery])).toEqual([
            ["issue.matched", ["poll", "push"]],
            ["issue.updated", ["poll", "push"]],
        ]);
        expect(redmine.requests).toHaveLength(0);
    });

    it("is not offered to a client on an older protocol", async () => {
        const { client, cleanup } = await createLegacyTestClient([
            createTicketEvents(getConfig()),
        ]);
        cleanups.push(cleanup);

        expect(client.getServerCapabilities()?.tools).toBeDefined();
        expect(client.getServerCapabilities()?.extensions).toBeUndefined();
        expect((await client.listTools()).tools).not.toHaveLength(0);
    });

    describe.each(["poll", "push"] as const)("over %s", (delivery) => {
        it.each([MATCHED, UPDATED])(
            "sends $name from now on and resumes from a cursor",
            async (type) => {
                redmine.add(1, 0, { status: REVIEW });
                redmine.add(2, 0);
                redmine.add(3, 0);
                const first = await connect();
                const subscription = await first.subscribe({
                    ...type,
                    delivery,
                });
                const { issueIds } = collect(subscription);

                await advance(90);
                expect(issueIds).toEqual([]);

                redmine.update(2, now(), { status: REVIEW });
                await advance(60);
                expect(issueIds).toEqual([2]);

                const { cursor } = subscription;
                await subscription.cancel();
                redmine.update(3, now(), { status: REVIEW });
                await advance(600);

                const second = await connect();
                const resumed = collect(
                    await second.subscribe({ ...type, delivery, cursor }),
                );
                await advance(1);
                expect(resumed.issueIds).toEqual([3]);
            },
        );

        it("starts again from now on a bad cursor and reports the gap", async () => {
            redmine.add(1, 0, { status: REVIEW });
            redmine.add(2, 0);
            const { subscribe } = await connect();
            const onGap = vi.fn();
            const { issueIds } = collect(
                await subscribe({
                    ...MATCHED,
                    delivery,
                    cursor: "bad",
                    onGap,
                }),
            );

            expect(onGap).toHaveBeenCalledExactlyOnceWith(
                expect.stringContaining('"matching":[1]'),
            );
            redmine.update(2, now() + 30, { status: REVIEW });
            await advance(60);
            expect(issueIds).toEqual([2]);
        });

        it.each([MATCHED, UPDATED])(
            "makes one request a minute for two idle $name subscriptions",
            async (type) => {
                redmine.add(1, -300, { status: REVIEW });
                const { subscribe } = await connect();
                collect(await subscribe({ ...type, delivery }));
                await advance(20);
                collect(await subscribe({ ...type, delivery }));
                await advance(3600 - 20);

                // One to start with, then one for each minute.
                expect(redmine.requests.length).toBeLessThanOrEqual(61);
                expect(redmine.requests.length).toBeGreaterThan(50);
            },
        );

        it("gives both subscriptions every event for the price of one", async () => {
            redmine.add(1, -300);
            redmine.add(2, -300);
            const { subscribe } = await connect();
            const a = collect(await subscribe({ ...UPDATED, delivery }));
            await advance(20);
            const b = collect(await subscribe({ ...UPDATED, delivery }));

            redmine.update(1, now());
            await advance(60);
            redmine.update(2, now());
            await advance(120);

            expect(a.issueIds).toEqual([1, 2]);
            expect(b.issueIds).toEqual([1, 2]);
            const reads = redmine.requests.filter(({ pathname }) =>
                /^\/issues\/\d/.test(pathname),
            );
            expect(reads).toHaveLength(2);
        });

        it("takes turns between subscriptions at different cursors", async () => {
            redmine.add(1, 0);
            const { subscribe } = await connect();
            const live = collect(await subscribe({ ...MATCHED, delivery }));
            await advance(30);
            const resumed = collect(
                await subscribe({
                    ...MATCHED,
                    delivery,
                    cursor: '{"matching":[7],"newest":null}',
                }),
            );
            redmine.update(1, now(), { status: REVIEW });
            await advance(270);

            expect(live.issueIds).toEqual([1]);
            expect(resumed.issueIds).toEqual([1]);
            // Two single starts and probes, and two full reads after the change.
            expect(redmine.requests.length).toBeLessThanOrEqual(8);
        });

        it("sends a large batch over several checks", async () => {
            const { subscribe } = await connect();
            const { issueIds } = collect(
                await subscribe({ ...MATCHED, delivery }),
            );
            for (let id = 1; id <= 150; id += 1) {
                redmine.add(id, 30, { status: REVIEW });
            }

            await advance(60);
            expect(issueIds).toHaveLength(100);
            // The start, a probe, and two pages.
            expect(redmine.requests).toHaveLength(4);

            await advance(60);
            expect(new Set(issueIds).size).toBe(150);
            expect(redmine.requests).toHaveLength(6);
        });

        it("ends the subscription when too many tickets match", async () => {
            const { subscribe } = await connect();
            const { done } = collect(await subscribe({ ...MATCHED, delivery }));
            for (let id = 1; id <= 501; id += 1) {
                redmine.add(id, 30, { status: REVIEW });
            }
            await advance(60);

            await expect(done).rejects.toMatchObject({ kind: "forbidden" });
            await expect(done).rejects.toThrow("Narrow the filter");
            const { length } = redmine.requests;
            await expect(
                subscribe({ ...MATCHED, delivery }),
            ).rejects.toMatchObject({ kind: "forbidden" });
            expect(redmine.requests).toHaveLength(length);
        });

        it("waits as long as Redmine asks, then carries on", async () => {
            redmine.add(1, 0);
            const { subscribe } = await connect();
            const { issueIds } = collect(
                await subscribe({ ...MATCHED, delivery }),
            );
            redmine.update(1, 30, { status: REVIEW });
            redmine.failureHeaders = { "Retry-After": "600" };
            redmine.onRequest = () => 503;

            await advance(60);
            expect(redmine.requests).toHaveLength(2);
            redmine.onRequest = () => undefined;
            await advance(599);
            expect(redmine.requests).toHaveLength(2);

            await advance(180);
            expect(issueIds).toEqual([1]);
        });
    });

    it("sends what it read before Redmine failed, then waits", async () => {
        for (const id of [1, 2, 3]) {
            redmine.add(id, -300);
        }
        const { subscribe } = await connect();
        const { issueIds } = collect(
            await subscribe({ ...UPDATED, delivery: "push" }),
        );
        for (const id of [1, 2, 3]) {
            redmine.update(id, 30 + id);
        }
        redmine.failureHeaders = { "Retry-After": "600" };
        redmine.onRequest = ({ pathname }) => {
            redmine.now = now();
            return pathname === "/issues/2.json" ? 503 : undefined;
        };

        await advance(60);
        expect(issueIds).toEqual([1]);
        // The start, a list, and two tickets.
        expect(redmine.requests).toHaveLength(4);
        redmine.onRequest = () => {
            redmine.now = now();
            return undefined;
        };
        await advance(590);
        expect(redmine.requests).toHaveLength(4);

        await advance(120);
        expect(issueIds).toEqual([1, 2, 3]);
    });

    it("starts a new subscription from now while another catches up", async () => {
        for (let id = 1; id <= 50; id += 1) {
            redmine.add(id, -300);
        }
        const first = await (await connect()).subscribe(UPDATED);
        const { cursor } = first;
        await first.cancel();
        await advance(300);
        for (let id = 1; id <= 50; id += 1) {
            redmine.update(id, now());
        }
        await advance(600);
        redmine.requests.length = 0;

        const { subscribe } = await connect();
        const resumed = collect(await subscribe({ ...UPDATED, cursor }));
        await advance(10);
        expect(resumed.issueIds).toHaveLength(20);
        const fresh = collect(await subscribe(UPDATED));
        await advance(600);
        expect(new Set(resumed.issueIds).size).toBe(50);
        expect(fresh.issueIds).toEqual([]);

        redmine.update(7, now());
        await advance(180);
        expect(resumed.issueIds.at(-1)).toBe(7);
        expect(fresh.issueIds).toEqual([7]);
        const lists = redmine.requests.filter(
            ({ pathname }) => pathname === "/issues.json",
        );
        // 790 seconds, so 13 minutes and the check it began with.
        expect(lists.length).toBeLessThanOrEqual(14);
    });

    it.each([
        { projectId: "" },
        { projectId: " " },
        { projectId: "\t", queryId: 3 },
        { issueIds: [] },
        { issueIds: ["#"] },
        { issueIds: [" "] },
        { issueIds: ["abc"] },
        { issueIds: ["1,2"] },
        { tag: " " },
        { customFields: [{ id: 1, value: " " }] },
    ])("refuses the blank or malformed filter %j", async (filter) => {
        const { client, subscribe } = await connect();

        await expect(
            subscribe({ name: "issue.matched", arguments: filter }),
        ).rejects.toMatchObject({ kind: "invalidParams" });
        expect(
            await client.callTool({ name: "list-issues", arguments: filter }),
        ).toMatchObject({ isError: true });
        expect(redmine.requests).toHaveLength(0);
    });

    it.each(
        ["issue.matched", "issue.updated"].flatMap((name) =>
            ["updatedOn", "assigned_to_id"].map((key) => ({ name, key })),
        ),
    )("refuses the unknown filter $key for $name", async ({ name, key }) => {
        const { subscribe } = await connect();

        const subscribed = subscribe({ name, arguments: { [key]: "me" } });
        await expect(subscribed).rejects.toMatchObject({
            kind: "invalidParams",
        });
        await expect(subscribed).rejects.toThrow(key);
        expect(redmine.requests).toHaveLength(0);
    });

    it("shares one start between new subscriptions while another catches up", async () => {
        for (let id = 1; id <= 250; id += 1) {
            redmine.add(id, 0);
        }
        await advance(600);
        const { client, subscribe } = await connect();
        const times = { start: Array<number>(), list: Array<number>() };
        redmine.onRequest = ({ pathname, searchParams }) => {
            redmine.now = now();
            if (pathname === "/issues.json") {
                times.list.push(now());
                if (searchParams.get("limit") === "1") {
                    times.start.push(now());
                }
            }
            return undefined;
        };
        const cursor = JSON.stringify({
            issuesFrom: 0,
            journalsFrom: 0,
            read: [],
            returned: [],
        });
        await subscribe({ ...UPDATED, cursor });

        for (let step = 0; step < 60; step += 1) {
            await client.request(
                { method: "events/poll", params: { ...UPDATED, cursor: null } },
                pollResultSchema,
            );
            await advance(10);
        }

        // Ten minutes: a start every other minute, taken out of the same budget.
        expect(times.start.length).toBeGreaterThan(1);
        expect(times.start.length).toBeLessThanOrEqual(6);
        expect(times.list.length).toBeLessThanOrEqual(12);
    });

    it("backs off up to 15 minutes while Redmine keeps failing", async () => {
        const { subscribe } = await connect();
        collect(await subscribe({ ...MATCHED, delivery: "push" }));
        redmine.onRequest = () => 500;
        await advance(3600);

        // After 1, 2, 4 and 8 minutes, then every 15.
        expect(redmine.requests.length).toBeLessThanOrEqual(8);
    });

    it("keeps to one request a minute whatever a client polls with", async () => {
        const { client } = await connect();
        const poll = (cursor: string | null) =>
            client.request(
                { method: "events/poll", params: { ...UPDATED, cursor } },
                pollResultSchema,
            );
        let { cursor } = await poll(null);

        for (let step = 1; step < 120; step += 1) {
            await advance(5);
            const own = await poll(cursor);
            ({ cursor } = own);
            const forged = await poll(
                JSON.stringify({
                    issuesFrom: step,
                    journalsFrom: step,
                    read: [],
                    returned: [],
                }),
            );
            const fresh = await poll(null);
            for (const { nextPollMs } of [own, forged, fresh]) {
                expect(nextPollMs).toBeGreaterThanOrEqual(60_000);
            }
        }

        // Fewer if a made-up cursor takes a turn and is never used again.
        expect(redmine.requests.length).toBeLessThanOrEqual(10);
        expect(redmine.requests.length).toBeGreaterThan(1);
    });

    it("limits the number of filters, and checks them one at a time", async () => {
        const answer = globalThis.fetch;
        let running = 0;
        let most = 0;
        vi.stubGlobal("fetch", async (url: string) => {
            running += 1;
            most = Math.max(most, running);
            await new Promise((resolve) => setTimeout(resolve, 100));
            running -= 1;
            return answer(url);
        });
        const { subscribe } = await connect();
        const subscriptions = Promise.allSettled(
            Array.from({ length: 12 }, (_, index) =>
                subscribe({
                    name: "issue.matched",
                    arguments: { trackerId: index + 1 },
                    delivery: "push",
                }),
            ),
        );
        await advance(5);

        const refused = (await subscriptions).filter(
            ({ status }) => status === "rejected",
        );
        expect(refused).toHaveLength(2);
        expect(refused[0]).toMatchObject({
            reason: { kind: "resourceExhausted" },
        });
        expect(most).toBe(1);
        expect(redmine.requests).toHaveLength(10);
    });
});
