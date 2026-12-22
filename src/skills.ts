import { fileURLToPath } from "node:url";

import type { ServerExtension } from "@modelcontextprotocol/server";
import { loadSkills } from "@modelcontextprotocol/server/ext/skills/node";

const PACKAGED_SKILLS = fileURLToPath(
    new URL("../companion-skills", import.meta.url),
);

/**
 * Loads the skills shipped in this package as an extension for
 * `createServer`. Rejects if a skill is invalid, so a broken package fails at
 * startup instead of serving no skill.
 */
export function loadPackagedSkills(): Promise<ServerExtension> {
    return loadSkills(PACKAGED_SKILLS, { strict: true });
}
