#!/usr/bin/env node
import { startServer } from "./server.js";
import { runWatch } from "./watch.js";

async function main() {
    const [command, ...args] = process.argv.slice(2);
    if (command === "watch") {
        process.exit(await runWatch(args));
    }

    try {
        await startServer();
    } catch (error) {
        console.error("Failed to start Redmine MCP server:", error);
        process.exit(1);
    }
}

void main();
