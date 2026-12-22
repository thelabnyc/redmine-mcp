import { execFileSync } from "node:child_process";

/** The stdio tests run the compiled CLI, so build it from the current source. */
export default function setup(): void {
    execFileSync("npm", ["run", "build"], { stdio: "inherit" });
}
