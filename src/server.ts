import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";

import { type Config, getConfig } from "./config.js";
import { RedmineClient } from "./redmine.js";
import { registerAllTools } from "./tools/index.js";

/**
 * Creates and configures the Redmine MCP server instance
 */
export function createServer(config: Config = getConfig()): McpServer {
    const redmineClient = new RedmineClient(config);

    const server = new McpServer({
        name: "redmine-mcp",
        version: "0.6.0",
    });

    registerAllTools(server, redmineClient, config);

    return server;
}

/**
 * Starts the MCP server over stdio, for clients on protocol 2026-07-28 and on
 * the older revisions. Rejects if the configuration is invalid.
 */
export function startServer(): Promise<void> {
    return Promise.try(() => {
        // serveStdio builds the server on the first client message, which is
        // too late to report a bad configuration.
        const config = getConfig();
        serveStdio(() => createServer(config), {
            onerror: (error) => {
                console.error("Redmine MCP server error:", error);
            },
        });
    });
}
