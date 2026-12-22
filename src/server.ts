import { McpServer, type ServerExtension } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";

import { type Config, getConfig } from "./config.js";
import { RedmineClient } from "./redmine.js";
import { loadPackagedSkills } from "./skills.js";
import { createTicketEvents } from "./ticket-events.js";
import { registerAllTools } from "./tools/index.js";

/**
 * Creates and configures the Redmine MCP server instance. It serves the
 * companion skill and ticket events only when given the results of
 * `loadPackagedSkills` and `createTicketEvents` in `extensions`. Share ticket
 * events only between servers with the same Redmine URL and API key, since they
 * are fetched with the credentials given to `createTicketEvents`.
 */
export function createServer(
    config: Config = getConfig(),
    extensions: readonly ServerExtension[] = [],
): McpServer {
    const redmineClient = new RedmineClient(config);

    const server = new McpServer(
        {
            name: "redmine-mcp",
            version: "0.6.0",
        },
        { extensions },
    );

    registerAllTools(server, redmineClient, config);

    return server;
}

/**
 * Starts the MCP server over stdio, for clients on protocol 2026-07-28 and on
 * the older revisions. Rejects if the configuration or a packaged skill is
 * invalid.
 */
export async function startServer(): Promise<void> {
    // serveStdio builds the server on the first client message, which is too
    // late to report a bad configuration or skill.
    const config = getConfig();
    const extensions = [await loadPackagedSkills(), createTicketEvents(config)];
    serveStdio(() => createServer(config, extensions), {
        onerror: (error) => {
            console.error("Redmine MCP server error:", error);
        },
    });
}
