## v0.7.0 (2026-12-22)

### BREAKING CHANGE

- RedmineClient.updateIssue() returns nothing. Call
  getIssue() after it to get the updated issue.
- createServer returns the McpServer from
  @modelcontextprotocol/server, not the one from @modelcontextprotocol/sdk.

### Feat

- offer issue.matched and issue.updated as MCP events (#39616)
- add redmine-mcp watch to print ticket events (#39614)
- check Redmine for ticket changes from a cursor (#39614)
- serve the companion skill over MCP (#39615)
- move to v2 of the MCP TypeScript SDK (#39613)
- filter issues by tag and add or remove tags

### Fix

- refuse unknown, blank and malformed event filters (#39616)
- address review (#39616)
- address review (#39614)
- address review (#39612)
- match the tag filter literally (#39612)
- reject filters that a saved query would ignore (#39612)
- report tag changes that did not take effect (#39612)
- report a successful update when reading the issue back fails (#39612)
- fail when the server ignores the tag filter (#39612)
- address review (#39613)
- keep the README and plugin manifests on the released version (#39613)

### Refactor

- shorten the update-issue result code (#39612)

## v0.6.0 (2026-12-15)

### BREAKING CHANGE

- redmine-mcp now needs Node 26.

### Feat

- move to Node 26 (#39179)

## v0.5.0 (2026-06-16)

### Feat

- add Redmine global search
- add Redmine watcher tools
- add Redmine time entry tools
- add Redmine attachment tools
- add Redmine versions and categories support
- add general Redmine issue listing
- add saved Redmine query listing
- add issue relation tools
- add codex plugin support

### Fix

- **deps**: update dependency zod to v4

### Refactor

- tweak file downloads

## v0.4.0 (2026-02-17)

### Feat

- add custom fields support to issue create/update

## v0.3.0 (2026-01-16)

### Feat

- add list-my-issues and list-projects tools

## v0.2.0 (2025-12-15)

### Feat

- add journal pagination to get-issue tool.

## v0.1.1 (2025-12-10)

### Fix

- bump

## v0.1.0 (2025-12-10)

### Feat

- add update-issue, list-project-members, list-issue-statuses, and whoami tools
- add get-issue tool
- initial commit

### Refactor

- code review tweaks
