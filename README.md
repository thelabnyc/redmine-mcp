# @thelabnyc/redmine-mcp

An MCP (Model Context Protocol) server that allows MCP-capable AI agents to interact with Redmine project management data.

## Features

- **Create issues** with full field support including fixed versions, categories, and custom fields
- **Fetch issue details** by ID, including subject, description, status, priority, and assignee
- **Update issues**: change status, assign users, add notes, set custom fields, and more
- **Log time** spent on issues with integrated time tracking
- **List issues** with general Redmine filters, saved queries, and optional includes
- **List issues** assigned to the current user, with filtering and sorting
- **Search Redmine globally** across issues, projects, wiki pages, attachments, and other content
- **List projects** accessible to the current user
- **List saved queries** visible to the current user
- **List project members** to find user IDs for assignments
- **Manage attachments**: fetch metadata, attach local files, download content, update descriptions, and delete files
- **Manage issue relations**: list, fetch, create, and delete Redmine relation records
- **Discover metadata**: list available statuses, trackers, priorities, versions, categories, and custom fields
- **Retrieve change history** (journals) with every request
- Optionally include attachments, watchers, relations, and child issues
- **Watch for ticket changes** from a script with `redmine-mcp watch`, or in Claude Code with MCP events

## Installation

```bash
npm install @thelabnyc/redmine-mcp
```

Most MCP hosts can run the published server directly with `npx`:

```bash
npx -y @thelabnyc/redmine-mcp@0.6.0
```

The server also serves a companion skill, which tells the agent how to use the
Redmine tools safely. Clients that support MCP skills get it when they connect,
with nothing else to install.

[Claude Code](https://code.claude.com/docs/en/mcp) supports MCP skills from
v2.1.331, but not in `claude -p` or the Agent SDK. On Team and Enterprise plans
they are off until an admin turns them on, or until January 21, 2027, when they
turn on by default.

For clients without MCP skills, configure the server and install the skill
separately:

```bash
npx skills add https://gitlab.com/thelabnyc/redmine-mcp
```

Or clone and build from source:

```bash
git clone https://gitlab.com/thelabnyc/redmine-mcp.git
cd redmine-mcp
npm install
npm run build
```

## Configuration

The server requires `REDMINE_URL` and `REDMINE_API_KEY`. Attachment path and
upload-size settings are optional:

| Variable                       | Description                                                                             | Example                     |
| ------------------------------ | --------------------------------------------------------------------------------------- | --------------------------- |
| `REDMINE_URL`                  | Base URL of your Redmine instance                                                       | `https://mycompany.plan.io` |
| `REDMINE_API_KEY`              | Your Redmine API key                                                                    | `abc123def456...`           |
| `REDMINE_MCP_FILE_ROOT`        | Directory that attachment upload paths must stay within; OS temp files are also allowed | `/Users/me/redmine-files`   |
| `REDMINE_MCP_MAX_UPLOAD_BYTES` | Maximum local file size allowed for `attach-file-to-issue` in bytes                     | `104857600`                 |

### Getting your Redmine API Key

1. Log into your Redmine instance
2. Go to **My Account** (click your name in the top right)
3. In the right sidebar, find **API access key**
4. Click **Show** to reveal your key, or **Reset** to generate a new one

## Usage with MCP Hosts

The server speaks MCP protocol revision 2026-07-28 as well as the older ones.
Most MCP hosts need the same pieces:

- command: `npx`
- args: `["-y", "@thelabnyc/redmine-mcp@0.6.0"]`
- environment: `REDMINE_URL` and `REDMINE_API_KEY`

The packaged `.mcp.npm.json` uses `${REDMINE_URL}` and
`${REDMINE_API_KEY}` placeholders for hosts that support environment-variable
interpolation. If you copy that file into a host that does not document this
syntax, replace the placeholders with your actual Redmine URL and API key.

### Claude Code

Add the server to your Claude Code configuration:

#### Project-level configuration

Create or edit `.claude/settings.json` in your project:

```json
{
    "mcpServers": {
        "redmine": {
            "command": "npx",
            "args": ["-y", "@thelabnyc/redmine-mcp@0.6.0"],
            "env": {
                "REDMINE_URL": "https://your-instance.plan.io",
                "REDMINE_API_KEY": "your-api-key-here"
            }
        }
    }
}
```

#### User-level configuration

Add to `~/.claude.json` to make available across all projects:

```json
{
    "mcpServers": {
        "redmine": {
            "command": "npx",
            "args": ["-y", "@thelabnyc/redmine-mcp@0.6.0"],
            "env": {
                "REDMINE_URL": "https://your-instance.plan.io",
                "REDMINE_API_KEY": "your-api-key-here"
            }
        }
    }
}
```

### OpenCode

Add the server to `opencode.json` or `opencode.jsonc`:

```jsonc
{
    "$schema": "https://opencode.ai/config.json",
    "mcp": {
        "redmine": {
            "type": "local",
            "command": ["npx", "-y", "@thelabnyc/redmine-mcp@0.6.0"],
            "enabled": true,
            "environment": {
                "REDMINE_URL": "https://your-instance.plan.io",
                "REDMINE_API_KEY": "your-api-key-here",
            },
        },
    },
}
```

### Using a local build

If you've cloned the repository:

```json
{
    "mcpServers": {
        "redmine": {
            "command": "node",
            "args": ["/path/to/redmine-mcp/dist/cli.js"],
            "env": {
                "REDMINE_URL": "https://your-instance.plan.io",
                "REDMINE_API_KEY": "your-api-key-here"
            }
        }
    }
}
```

The repository's `.mcp.json` is intended for this local build workflow. Plugin
metadata that should work for normal users points at `.mcp.npm.json`, which
launches the published package with `npx`.

Plugin manifests live in `.codex-plugin/plugin.json` and
`.claude-plugin/plugin.json`. Keep both manifests versioned together. The Codex
manifest also carries Codex UI presentation metadata under `interface`, so it
intentionally has Codex-only fields that the Claude manifest does not need.
Manifest paths are plugin-root relative, so both manifests point at the shared
`./.mcp.npm.json`. Only the Codex manifest lists `./companion-skills/`. Claude
Code gets the skill from the server. It would also load a folder named `skills/`
from the plugin, whatever the manifest says, and show the skill twice.

## Available Tools

### get-issue

Fetch details about a Redmine issue by ID.

**Parameters:**

| Parameter            | Type    | Required | Description                          |
| -------------------- | ------- | -------- | ------------------------------------ |
| `issueId`            | string  | Yes      | Issue ID (e.g., `#12345` or `12345`) |
| `includeAttachments` | boolean | No       | Include file attachments             |
| `includeWatchers`    | boolean | No       | Include watchers list                |
| `includeRelations`   | boolean | No       | Include related issues               |
| `includeChildren`    | boolean | No       | Include child issues                 |

**Note:** Change history (journals) is always included by default.

**Example prompt:**

> "Look up Redmine issue #12345 and summarize the recent activity"

### get-attachment

Fetch metadata for a Redmine attachment by ID.

**Parameters:**

| Parameter      | Type   | Required | Description          |
| -------------- | ------ | -------- | -------------------- |
| `attachmentId` | number | Yes      | Attachment record ID |

**Example prompt:**

> "Show me attachment 42"

### attach-file-to-issue

Upload a local file to Redmine and attach it to an issue. The local file must be inside `REDMINE_MCP_FILE_ROOT` or the OS temp directory. Callers must summarize the target issue, file path, filename, description, content type, notes, and private-notes setting in human-readable form and get explicit user confirmation before using this tool.

**Parameters:**

| Parameter      | Type          | Required | Description                                                      |
| -------------- | ------------- | -------- | ---------------------------------------------------------------- |
| `issueId`      | string/number | Yes      | Issue ID (e.g., `#12345` or `12345`)                             |
| `filePath`     | string        | Yes      | Local path to the file to upload                                 |
| `filename`     | string        | No       | Filename to store in Redmine; defaults to basename of `filePath` |
| `description`  | string        | No       | Attachment description                                           |
| `contentType`  | string        | No       | Attachment content type                                          |
| `notes`        | string        | No       | Optional issue note to add with the upload                       |
| `privateNotes` | boolean       | No       | Make the issue note private                                      |

**Example prompt:**

> "Attach `/tmp/error.log` to issue #12345 as supporting evidence"

### download-attachment

Download a Redmine attachment's `content_url` to a generated OS temp directory. The tool writes the file using the attachment filename from Redmine and returns the saved path.

**Parameters:**

| Parameter      | Type   | Required | Description          |
| -------------- | ------ | -------- | -------------------- |
| `attachmentId` | number | Yes      | Attachment record ID |

**Example prompt:**

> "Download attachment 42"

### update-attachment

Update a Redmine attachment description. Callers must summarize the attachment ID and new description in human-readable form and get explicit user confirmation before using this tool.

**Parameters:**

| Parameter      | Type   | Required | Description                |
| -------------- | ------ | -------- | -------------------------- |
| `attachmentId` | number | Yes      | Attachment record ID       |
| `description`  | string | Yes      | New attachment description |

**Example prompt:**

> "Update attachment 42's description"

### delete-attachment

Delete a Redmine attachment by ID. Callers must summarize the attachment ID and delete action in human-readable form and get explicit user confirmation before using this tool.

**Parameters:**

| Parameter      | Type   | Required | Description          |
| -------------- | ------ | -------- | -------------------- |
| `attachmentId` | number | Yes      | Attachment record ID |

**Example prompt:**

> "Delete attachment 42"

### list-issue-relations

List relation records for a Redmine issue. This exposes Redmine's `GET /issues/:issue_id/relations.json` endpoint.

**Parameters:**

| Parameter | Type   | Required | Description                                 |
| --------- | ------ | -------- | ------------------------------------------- |
| `issueId` | string | Yes      | Source issue ID (e.g., `#12345` or `12345`) |

**Example prompt:**

> "List the related tickets for issue #12345"

### get-issue-relation

Fetch one Redmine issue relation record by relation ID.

**Parameters:**

| Parameter    | Type   | Required | Description        |
| ------------ | ------ | -------- | ------------------ |
| `relationId` | number | Yes      | Relation record ID |

**Example prompt:**

> "Show me relation 1819"

### create-issue-relation

Create a Redmine issue relation. This exposes Redmine's `POST /issues/:issue_id/relations.json` endpoint. The `issueId` parameter is the source/from issue, and `issueToId` is the target/to issue.

**Parameters:**

| Parameter      | Type   | Required | Description                                         |
| -------------- | ------ | -------- | --------------------------------------------------- |
| `issueId`      | string | Yes      | Source/from issue ID (e.g., `#12345` or `12345`)    |
| `issueToId`    | number | Yes      | Target/to related issue ID                          |
| `relationType` | string | No       | Relation type; defaults to `relates`                |
| `delay`        | number | No       | Delay in days for `precedes` or `follows` relations |

Supported relation types are `relates`, `duplicates`, `duplicated`, `blocks`, `blocked`, `precedes`, `follows`, `copied_to`, and `copied_from`.

**Example prompt:**

> "Relate issue #12345 to issue #67890"

### delete-issue-relation

Delete a Redmine issue relation record by relation ID. Redmine does not provide an update endpoint for relation records; callers that need to change a relation should delete the old relation and create the desired new relation explicitly.

**Parameters:**

| Parameter    | Type   | Required | Description                  |
| ------------ | ------ | -------- | ---------------------------- |
| `relationId` | number | Yes      | Relation record ID to delete |

**Example prompt:**

> "Delete relation 1819"

### add-issue-watcher

Add a watcher to a Redmine issue. Callers must summarize the target issue and watcher user in human-readable form and get explicit user confirmation before using this tool.

**Parameters:**

| Parameter | Type          | Required | Description                          |
| --------- | ------------- | -------- | ------------------------------------ |
| `issueId` | string/number | Yes      | Issue ID (e.g., `#12345` or `12345`) |
| `userId`  | number        | Yes      | Redmine user ID to add as a watcher  |

**Example prompt:**

> "Add user 15 as a watcher on issue #12345"

### remove-issue-watcher

Remove a watcher from a Redmine issue. Callers must summarize the target issue and watcher user in human-readable form and get explicit user confirmation before using this tool.

**Parameters:**

| Parameter | Type          | Required | Description                            |
| --------- | ------------- | -------- | -------------------------------------- |
| `issueId` | string/number | Yes      | Issue ID (e.g., `#12345` or `12345`)   |
| `userId`  | number        | Yes      | Redmine user ID to remove as a watcher |

**Example prompt:**

> "Remove user 15 from the watcher list for issue #12345"

### create-issue

Create a new Redmine issue.

**Parameters:**

| Parameter        | Type          | Required | Description                                               |
| ---------------- | ------------- | -------- | --------------------------------------------------------- |
| `projectId`      | string/number | Yes      | Project identifier (string slug or numeric ID)            |
| `subject`        | string        | Yes      | Issue subject/title                                       |
| `description`    | string        | No       | Issue description                                         |
| `statusId`       | number        | No       | Status ID to set                                          |
| `priorityId`     | number        | No       | Priority ID to set                                        |
| `assignedToId`   | number        | No       | User ID to assign                                         |
| `trackerId`      | number        | No       | Tracker ID to set                                         |
| `parentIssueId`  | number        | No       | Parent issue ID                                           |
| `fixedVersionId` | number        | No       | Fixed version ID to set                                   |
| `categoryId`     | number        | No       | Issue category ID to set                                  |
| `startDate`      | string        | No       | Start date (YYYY-MM-DD format)                            |
| `dueDate`        | string        | No       | Due date (YYYY-MM-DD format)                              |
| `doneRatio`      | number        | No       | Percent done (0-100)                                      |
| `estimatedHours` | number        | No       | Estimated hours for the issue                             |
| `isPrivate`      | boolean       | No       | Whether the issue is private                              |
| `watcherUserIds` | number[]      | No       | User IDs to add as issue watchers                         |
| `customFields`   | array         | No       | Custom field values (see [Custom Fields](#custom-fields)) |

**Example prompt:**

> "Create a bug in project 'my-app' titled 'Login page crashes on submit'"

### update-issue

Update a Redmine issue. Can change fields, add notes, and log time spent.

The result holds the updated `issue` and its `journalPagination`, plus these fields when they apply:

- `issue_error`: the update was saved, but the issue could not be read back, so `issue` and `journalPagination` are left out. Don't repeat the update.
- `remove_tags_not_found`: names in `removeTags` that were not on the issue. Names match exactly, including letter case.
- `tags_error`: tag changes that did not take effect or could not be checked.

**Parameters:**

| Parameter        | Type    | Required | Description                                                 |
| ---------------- | ------- | -------- | ----------------------------------------------------------- |
| `issueId`        | string  | Yes      | Issue ID (e.g., `#12345` or `12345`)                        |
| `subject`        | string  | No       | New issue subject/title                                     |
| `description`    | string  | No       | New issue description                                       |
| `statusId`       | number  | No       | Status ID to set                                            |
| `priorityId`     | number  | No       | Priority ID to set                                          |
| `assignedToId`   | number  | No       | User ID to assign (use 0 to unassign)                       |
| `trackerId`      | number  | No       | Tracker ID to set                                           |
| `parentIssueId`  | number  | No       | Parent issue ID                                             |
| `fixedVersionId` | number  | No       | Fixed version ID to set                                     |
| `categoryId`     | number  | No       | Issue category ID to set                                    |
| `startDate`      | string  | No       | Start date (YYYY-MM-DD format)                              |
| `dueDate`        | string  | No       | Due date (YYYY-MM-DD format)                                |
| `doneRatio`      | number  | No       | Percent done (0-100)                                        |
| `estimatedHours` | number  | No       | Estimated hours for the issue                               |
| `notes`          | string  | No       | Comment/note to add to the issue journal                    |
| `privateNotes`   | boolean | No       | Make the notes private                                      |
| `addTags`        | array   | No       | Tags to add, keeping the others (redmine_tagging plugin)    |
| `removeTags`     | array   | No       | Tags to remove, keeping the others (redmine_tagging plugin) |
| `logHours`       | number  | No       | Hours to log as a time entry                                |
| `logActivityId`  | number  | No       | Activity ID for time entry (uses default if omitted)        |
| `logComments`    | string  | No       | Comments for the time entry                                 |
| `logSpentOn`     | string  | No       | Date for time entry (YYYY-MM-DD, defaults to today)         |
| `customFields`   | array   | No       | Custom field values (see [Custom Fields](#custom-fields))   |

**Example prompt:**

> "Update issue #12345 to status 2 and assign to user 5"
>
> "Add a note to issue #6789 saying 'Fixed the bug' and log 1.5 hours"

### list-time-entries

List Redmine time entries with optional filters and pagination.

**Parameters:**

| Parameter    | Type          | Required | Description                        |
| ------------ | ------------- | -------- | ---------------------------------- |
| `issueId`    | string/number | No       | Filter by issue ID                 |
| `projectId`  | string/number | No       | Filter by project ID or identifier |
| `userId`     | number/string | No       | Filter by user ID, or `"me"`       |
| `spentOn`    | string        | No       | Exact spent date (YYYY-MM-DD)      |
| `from`       | string        | No       | Start date (YYYY-MM-DD)            |
| `to`         | string        | No       | End date (YYYY-MM-DD)              |
| `activityId` | number        | No       | Filter by time entry activity ID   |
| `limit`      | number        | No       | Maximum results to return          |
| `offset`     | number        | No       | Number of results to skip          |

**Example prompt:**

> "List my time entries for project 'my-app' from 2026-06-01 to 2026-06-30"

### get-time-entry

Fetch one Redmine time entry by ID.

**Parameters:**

| Parameter     | Type   | Required | Description   |
| ------------- | ------ | -------- | ------------- |
| `timeEntryId` | number | Yes      | Time entry ID |

**Example prompt:**

> "Show me time entry 100"

### create-time-entry

Create a Redmine time entry for exactly one issue or numeric project ID. Callers must summarize the target issue or project, hours, activity, spent date, comments, and custom fields in human-readable form and get explicit user confirmation before using this tool.

**Parameters:**

| Parameter      | Type          | Required | Description                                                   |
| -------------- | ------------- | -------- | ------------------------------------------------------------- |
| `issueId`      | string/number | No       | Issue ID; exactly one of `issueId` or `projectId` is required |
| `projectId`    | string/number | No       | Numeric project ID; exactly one target is required            |
| `hours`        | number        | Yes      | Hours to log                                                  |
| `activityId`   | number        | No       | Time entry activity ID                                        |
| `spentOn`      | string        | No       | Spent date (YYYY-MM-DD)                                       |
| `comments`     | string        | No       | Time entry comments                                           |
| `customFields` | array         | No       | Custom field values                                           |

**Example prompt:**

> "Log 2.5 hours on issue #12345 for development today"

### update-time-entry

Update a Redmine time entry. Redmine returns an empty response to the update request, so this tool fetches and returns the refreshed time entry after the update. Callers must summarize the time entry ID and all planned changes in human-readable form and get explicit user confirmation before using this tool.

**Parameters:**

| Parameter      | Type   | Required | Description             |
| -------------- | ------ | -------- | ----------------------- |
| `timeEntryId`  | number | Yes      | Time entry ID           |
| `hours`        | number | No       | Hours to set            |
| `activityId`   | number | No       | Time entry activity ID  |
| `spentOn`      | string | No       | Spent date (YYYY-MM-DD) |
| `comments`     | string | No       | Time entry comments     |
| `customFields` | array  | No       | Custom field values     |

**Example prompt:**

> "Update time entry 100 to 3 hours"

### delete-time-entry

Delete a Redmine time entry by ID. Callers must summarize the time entry ID and delete action in human-readable form and get explicit user confirmation before using this tool.

**Parameters:**

| Parameter     | Type   | Required | Description   |
| ------------- | ------ | -------- | ------------- |
| `timeEntryId` | number | Yes      | Time entry ID |

**Example prompt:**

> "Delete time entry 100"

### list-time-entry-activities

List Redmine time entry activities. Use this to discover activity IDs before creating or updating time entries.

**Parameters:** None.

**Example prompt:**

> "List available time entry activities"

### list-my-issues

List issues assigned to the current user, with optional filtering and sorting.

**Parameters:**

| Parameter   | Type          | Required | Description                                           |
| ----------- | ------------- | -------- | ----------------------------------------------------- |
| `statusId`  | number/string | No       | Filter by status ID, or `"open"`, `"closed"`, `"*"`   |
| `projectId` | string/number | No       | Filter by project                                     |
| `limit`     | number        | No       | Maximum results to return                             |
| `offset`    | number        | No       | Number of results to skip for pagination              |
| `sort`      | string        | No       | Sort order (default: `priority:desc,updated_on:desc`) |

**Example prompt:**

> "What issues are assigned to me?"

### list-issues

List Redmine issues using general issue filters. This calls Redmine `GET /issues.json` and returns full issue objects plus `total_count`, `offset`, and `limit` metadata. Use `list-queries` to discover saved query IDs for the `queryId` parameter. The only filter a saved query can be combined with is `projectId`, since Redmine ignores the others. Sorting, pagination, and include options still work.

**Parameters:**

| Parameter            | Type          | Required | Description                                         |
| -------------------- | ------------- | -------- | --------------------------------------------------- |
| `issueIds`           | array         | No       | Issue IDs; strings may include `#` prefixes         |
| `projectId`          | string/number | No       | Filter by project ID or identifier                  |
| `trackerId`          | number        | No       | Filter by tracker ID                                |
| `statusId`           | number/string | No       | Filter by status ID, or `"open"`, `"closed"`, `"*"` |
| `assignedToId`       | number/string | No       | Filter by assignee user ID, or `"me"`               |
| `parentId`           | number        | No       | Filter by parent issue ID                           |
| `createdOn`          | string        | No       | Redmine `created_on` filter expression              |
| `updatedOn`          | string        | No       | Redmine `updated_on` filter expression              |
| `tag`                | string        | No       | Filter by one tag (redmine_tagging plugin)          |
| `customFields`       | array         | No       | Custom field filters, serialized as `cf_<id>=value` |
| `queryId`            | number        | No       | Saved query ID; only other filter is `projectId`    |
| `includeAttachments` | boolean       | No       | Include issue attachments                           |
| `includeRelations`   | boolean       | No       | Include issue relations                             |
| `sort`               | string        | No       | Sort order, e.g. `updated_on:desc`                  |
| `limit`              | number        | No       | Maximum results to return                           |
| `offset`             | number        | No       | Number of results to skip for pagination            |

**Example prompt:**

> "List open bugs in project 'my-app' updated this month"

### search-redmine

Search Redmine globally using `GET /search.json`. Returns `results`, `total_count`, `offset`, and `limit`.

**Parameters:**

| Parameter     | Type           | Required | Description                                                                                                |
| ------------- | -------------- | -------- | ---------------------------------------------------------------------------------------------------------- |
| `query`       | string         | Yes      | Search query, sent as Redmine `q`                                                                          |
| `scope`       | string         | No       | Optional Redmine search scope                                                                              |
| `allWords`    | boolean        | No       | `true` requires all words; `false` explicitly disables all words                                           |
| `titlesOnly`  | boolean        | No       | `true` searches titles only; `false` is omitted                                                            |
| `issues`      | boolean        | No       | `true` narrows scope to issues; `false` is omitted                                                         |
| `news`        | boolean        | No       | `true` narrows scope to news; `false` is omitted                                                           |
| `documents`   | boolean        | No       | `true` narrows scope to documents; `false` is omitted                                                      |
| `changesets`  | boolean        | No       | `true` narrows scope to changesets; `false` is omitted                                                     |
| `wikiPages`   | boolean        | No       | `true` narrows scope to wiki pages; `false` is omitted                                                     |
| `messages`    | boolean        | No       | `true` narrows scope to messages; `false` is omitted                                                       |
| `projects`    | boolean        | No       | `true` narrows scope to projects; `false` is omitted                                                       |
| `attachments` | boolean/"only" | No       | `true` includes attachment content, `false` disables attachment search, `"only"` searches attachments only |
| `openIssues`  | boolean        | No       | `true` restricts issue results to open issues; `false` is omitted                                          |
| `limit`       | number         | No       | Maximum results to return                                                                                  |
| `offset`      | number         | No       | Number of results to skip for pagination                                                                   |

**Example prompt:**

> "Search Redmine for cache invalidation across issues and wiki pages"

### list-projects

List all projects accessible to the current user.

**Parameters:**

| Parameter | Type   | Required | Description                              |
| --------- | ------ | -------- | ---------------------------------------- |
| `limit`   | number | No       | Maximum results to return                |
| `offset`  | number | No       | Number of results to skip for pagination |

**Example prompt:**

> "What Redmine projects do I have access to?"

### list-queries

List saved Redmine issue queries visible to the current user.

**Parameters:**

| Parameter | Type   | Required | Description                              |
| --------- | ------ | -------- | ---------------------------------------- |
| `limit`   | number | No       | Maximum results to return                |
| `offset`  | number | No       | Number of results to skip for pagination |

**Example prompt:**

> "What saved Redmine queries can I use?"

### list-project-members

List all members of a Redmine project. Use this to find user IDs for assigning issues.

**Parameters:**

| Parameter   | Type   | Required | Description                                          |
| ----------- | ------ | -------- | ---------------------------------------------------- |
| `projectId` | string | Yes      | Project ID or identifier (e.g., `my-project` or `1`) |
| `limit`     | number | No       | Maximum number of members to return (default 25)     |
| `offset`    | number | No       | Number of members to skip for pagination             |

**Example prompt:**

> "Who can I assign issues to in project 'my-project'?"

### list-project-versions

List versions for a Redmine project. Use this to discover fixed version IDs before setting `fixedVersionId` on `create-issue` or `update-issue`.

**Parameters:**

| Parameter   | Type          | Required | Description                                    |
| ----------- | ------------- | -------- | ---------------------------------------------- |
| `projectId` | string/number | Yes      | Project identifier (string slug or numeric ID) |

**Example prompt:**

> "What versions are available for project 'my-app'?"

### list-project-issue-categories

List issue categories for a Redmine project. Use this to discover category IDs before setting `categoryId` on `create-issue` or `update-issue`.

**Parameters:**

| Parameter   | Type          | Required | Description                                    |
| ----------- | ------------- | -------- | ---------------------------------------------- |
| `projectId` | string/number | Yes      | Project identifier (string slug or numeric ID) |

**Example prompt:**

> "What issue categories are available for project 'my-app'?"

### list-issue-statuses

List all available issue statuses. Use this to find valid status IDs when updating issues.

**Parameters:** None

**Example prompt:**

> "What statuses can I set for issues?"

### list-trackers

List all available trackers (e.g., Bug, Feature, Support). Use this to find valid tracker IDs.

**Parameters:** None

**Example prompt:**

> "What trackers are available?"

### list-issue-priorities

List all available issue priorities. Use this to find valid priority IDs.

**Parameters:** None

**Example prompt:**

> "What priority levels can I set?"

### list-project-custom-fields

List the custom fields available for issues in a given project. Use this to discover custom field IDs before setting them on `create-issue` or `update-issue`.

**Parameters:**

| Parameter   | Type          | Required | Description                                    |
| ----------- | ------------- | -------- | ---------------------------------------------- |
| `projectId` | string/number | Yes      | Project identifier (string slug or numeric ID) |

**Example prompt:**

> "What custom fields are available for project 'my-app'?"

### whoami

Get information about the currently authenticated Redmine user.

**Parameters:** None

**Example prompt:**

> "Who am I logged in as in Redmine?"

### Custom Fields

The `customFields` parameter on `create-issue` and `update-issue` accepts an array of objects:

```json
[
    { "id": 1, "value": "Sprint 5" },
    { "id": 2, "value": ["option1", "option2"] }
]
```

Use `list-project-custom-fields` to discover available custom field IDs for a project. Multi-value fields accept an array of strings.

## Watching for ticket changes

`redmine-mcp watch <event type> [filters]` runs until you stop it and prints one line of JSON per event, so a script can start an agent for each ticket. It uses the same `REDMINE_URL` and `REDMINE_API_KEY` as the server. Install it with `npm install -g @thelabnyc/redmine-mcp`.

| Event type      | Fires when                                                                                          | At startup                      | Without `--status` |
| --------------- | --------------------------------------------------------------------------------------------------- | ------------------------------- | ------------------ |
| `issue.matched` | A ticket starts matching the filters. It fires again only if the ticket leaves them and comes back. | Prints every current match      | Open tickets       |
| `issue.updated` | A matching ticket gets a journal entry (a field change or a note).                                  | Prints only updates from now on | All tickets        |

| Filter           | Value                                                                                                       |
| ---------------- | ----------------------------------------------------------------------------------------------------------- |
| `--issue`        | Ticket ID. Repeat for more than one                                                                         |
| `--project`      | Project ID or identifier                                                                                    |
| `--tracker`      | Tracker ID                                                                                                  |
| `--status`       | Status ID, `open`, `closed` or `'*'`                                                                        |
| `--assignee`     | User ID or `me`                                                                                             |
| `--parent`       | Parent ticket ID                                                                                            |
| `--tag`          | One tag (redmine_tagging plugin)                                                                            |
| `--custom-field` | `<id>=<value>`. Repeat for other field IDs                                                                  |
| `--query`        | Saved query ID, only for `issue.matched`. Combines only with `--project`, which a project's own query needs |

This starts an agent for each ticket assigned to you in status 7:

```bash
set -o pipefail
command -v jq >/dev/null || { echo "Install jq first" >&2; exit 1; }
redmine-mcp watch issue.matched --assignee me --status 7 |
    while IFS= read -r event; do
        if id=$(jq -er '.data.issueId | numbers' <<<"$event"); then
            claude -p "Test ticket #$id" </dev/null
        fi
    done
```

**The subject line is untrusted text.** Anyone who can file a ticket can write instructions in it, and names can carry them too. Pass the agent only the numeric ID, as above, and let it read the ticket itself. The ticket is untrusted too, so give the agent only the tools and permissions the task needs, and keep its permission prompts on. The `</dev/null` stops the agent from reading the events meant for the loop.

An event looks like this. `status`, `assignee` and `priority` are the ticket's values when it was read. `issue.updated` adds `journalId`, `author` and `changedFields`, where a note shows up as `notes` without its text.

```json
{
    "name": "issue.matched",
    "eventId": "123:2026-01-05T12:00:00Z",
    "timestamp": "2026-01-05T12:00:00Z",
    "data": {
        "issueId": 123,
        "subject": "Checkout button does nothing",
        "url": "https://redmine.example.com/issues/123",
        "status": { "id": 7, "name": "Ready for Review" },
        "assignee": { "id": 4, "name": "Jane Smith" },
        "priority": { "id": 2, "name": "Normal" }
    }
}
```

### Load on Redmine

`watch` asks Redmine for changes, one request at a time, and waits at least 60 seconds after each check. `--interval <seconds>` makes it slower, never faster.

- A check that finds nothing new makes one request.
- `issue.updated` reads at most 20 changed tickets per check and leaves the rest for the next one, so a bulk edit takes a few minutes to come through.
- On a 429, a 5xx or a network error it logs to stderr and tries again later, after the time in `Retry-After` or with waits that grow to 15 minutes. It then carries on from where it was.

It exits with an error on a bad filter, when Redmine refuses the request (a 401 or 403, for example), or when `issue.matched` finds more than 500 tickets, or more than 100 with `--query`.

### What it can miss

- Nothing is saved to disk, so a restart prints every current match again.
- `issue.updated` starts from Redmine's first answer. If Redmine is down when `watch` starts, updates made before it answers are left out.
- A ticket that leaves the filters and comes back between two checks doesn't fire again. Neither does one that comes back with the same `updated_on`.
- `issue.matched` looks for a change in the number of matches or in the newest one. If a ticket starts matching without being updated itself while another stops matching, it is picked up at the next change.
- `issue.updated` leaves out an update that takes the ticket out of the filters. Redmine also doesn't count removing an attachment, or adding or removing a relation, as an update to the ticket, so those can be missed.
- Redmine ignores a custom field ID it doesn't know, or one that isn't set up as a filter. Check what a filter matches with `list-issues` first.

## Ticket events in Claude Code

The MCP server offers the same two event types as [MCP events](https://code.claude.com/docs/en/mcp), so Claude can subscribe to one during a session and start working when a ticket changes. For an unattended loop, use `redmine-mcp watch` instead.

1. Add the server with `claude mcp add`, in `.mcp.json` or through a Claude Code plugin.
2. Start Claude Code with events turned on:

    ```bash
    CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1 claude
    ```

3. Ask for what you want to watch, e.g. "Subscribe to `issue.matched` for tickets assigned to me in Ready for Review", and approve the prompt.

The filters are the ones `list-issues` takes, without dates, sorting and paging. `queryId` works only for `issue.matched`, with a saved query of up to 100 tickets. Both event types start from now, so tickets that already match are not sent. If the same filters are already being watched, a new subscription can include changes from the last two minutes.

**The subject and names in an event are untrusted text.** Anyone who can file a ticket can write instructions in them, and Claude reads them with the permissions of your session. Keep permission prompts on.

Limits in Claude Code:

- Events are in beta. They need v2.1.345 or later and a claude.ai sign-in on a Pro, Max or Ultra plan.
- They work only in an interactive terminal session with Code Mode off, and not in the `bypassPermissions` and `dontAsk` permission modes.
- A subscription ends when you exit or run `/clear`.
- Claude stops responding to events after 20 responses without a message from you.

If the server's `/mcp` page has no **Protocol** row, `npx` probably took over 3 seconds to start and the connection fell back to an older protocol, which has no events. Run `npm install -g @thelabnyc/redmine-mcp`, change the server's `command` to `redmine-mcp` with no `args`, then select **Reconnect**.

The server asks Redmine at most once a minute for each event type and set of filters, however many subscriptions share them, and one request at a time. It takes up to 10 sets of filters per event type. A failing Redmine and more than 500 matches are handled as in `watch`, and the same changes can be missed.

## Development

```bash
# Install dependencies
npm install

# Run tests
npm test

# Run tests in watch mode
npm run test:watch

# Build
npm run build

# Lint
npm run lint
```

## License

ISC
