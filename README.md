# md-chokidar

**md-chokidar** is a lightweight Node.js tool that watches a project directory for markdown instruction files (`.md`, `.mdc`) and centralizes them into a single base directory — replacing the originals with symlinks. This is designed for AI-assisted development workflows where multiple projects each have their own agent instruction files (e.g. `CLAUDE.md`, `agents.md`, memory files). Instead of those files living scattered across projects, md-chokidar moves them into one organized location while keeping them transparently accessible in-place via symlinks.

This means Claude Code and other AI tools continue to find and read the files exactly where they expect them — but all the actual content is stored and managed centrally.

---

## How It Works

When a matching file is detected in the watched project:

1. The file is **copied** to `baseDir/<projectName>/<relative-path>`
2. The **original is deleted**
3. A **symlink** is created at the original path pointing to the copy in `baseDir`

```
Before:
  /projects/my-app/CLAUDE.md                        <- regular file

After:
  /projects/my-app/CLAUDE.md                        <- symlink
  /AI-Ops-Nexus/my-app/CLAUDE.md                    <- real file (centralized)
```

Reads and edits made at the original path go through the symlink transparently. The full folder hierarchy of the source project is preserved inside `baseDir`.

---

## Installation

```bash
npm install
```

---

## Interactive CLI

```bash
npm run cli
# or, if linked globally: md-chokidar
```

Lists every project defined in the `projects` array of `md-chokidar.config.json`, navigable with the arrow keys. Selecting a project shows its live Watch/Restore status and lets you:

- **Start watch** — spawns a detached background watcher for that project (keeps running after the CLI exits). Logs go to `.run/<project>.watch.log`.
- **Stop watch** — sends `SIGTERM` to the running watcher.
- **Run restore** — runs the restore process for that project, streaming output to the terminal.

Each action is guarded by a PID-file lock (`.run/<project>.<action>.pid`): trying to start a watch or restore that's already running for a project shows an error instead of starting a duplicate process.

---

## Configuration — `md-chokidar.config.json`

All persistent settings live in `md-chokidar.config.json` at the project root. Copy `md-chokidar.config.example.json` to get started.

```json
{
  "baseDir": "/Users/you/projects/AI/AI-Ops-Nexus",
  "fileToWatch": ["*.md", "*.mdc"],
  "startWithScan": true,
  "projects": [
    { "name": "my-app", "path": "/Users/you/projects/my-app" },
    { "name": "another-app", "path": "/Users/you/projects/another-app", "fileToWatch": ["*.md"] }
  ]
}
```

| Field           | Type       | Required | Description                                                                                       |
|-----------------|------------|----------|---------------------------------------------------------------------------------------------------|
| `baseDir`       | `string`   | Yes      | Absolute path to the directory where all centralized files are stored. Created if it doesn't exist |
| `fileToWatch`   | `string[]` | No       | Glob patterns for files to watch (e.g. `["*.md", "*.mdc"]`). Used when `--watch-for` is not passed via CLI |
| `startWithScan` | `boolean`  | No       | If `true`, scan and process all existing matching files when the watcher starts. Default: `false` |
| `projects`      | `object[]` | No       | Projects listed in the [interactive CLI](#interactive-cli). Each entry needs a `path`; `name` defaults to the last path segment. `fileToWatch`/`startWithScan` per entry override the top-level defaults |

### Option details

#### `baseDir`
The root of your centralized store. All files from all watched projects are organized under this path:
```
baseDir/
├── my-app/
│   └── CLAUDE.md
└── another-project/
    └── .claude/
        └── agents.md
```

#### `fileToWatch`
An array of glob patterns. Supports `*` as a wildcard. Examples:
- `"*.md"` — all Markdown files
- `"*.mdc"` — all MDC files (Cursor rules)
- `"CLAUDE.md"` — only the exact file named `CLAUDE.md`

These patterns are matched against the **filename only** (not the full path), so `*.md` will match any `.md` file regardless of how deep it is in the project.

If both `fileToWatch` (config) and `--watch-for` (CLI) are provided, the CLI value takes priority.

#### `startWithScan`
When `true`, the watcher performs an initial scan of the target project on startup and processes any matching files that are not yet symlinks. Useful when:
- Running the watcher on a project for the first time
- Resuming after the watcher was stopped and new files were added in the meantime

Can be overridden per-run via the `--start-with-scan` CLI flag.

---

## Watcher

### Start

```bash
npm run watch-agents <projectPath> [--watch-for <patterns>] [--start-with-scan [true|false]]
```

#### Arguments

| Argument            | Description                                                                                                  |
|---------------------|--------------------------------------------------------------------------------------------------------------|
| `<projectPath>`     | Absolute path to the project to watch. The **last segment** of the path becomes the project name in `baseDir` |
| `--watch-for`       | Comma-separated glob patterns, e.g. `"*.md,*.mdc"`. Overrides `fileToWatch` from config                     |
| `--start-with-scan` | Process existing files on startup. Pass `true` or `false`. Overrides `startWithScan` from config            |

#### Examples

```bash
# Use all settings from config
npm run watch-agents /Users/you/projects/my-app

# Override patterns via CLI
npm run watch-agents /Users/you/projects/my-app --watch-for "*.md,*.mdc"

# Force a startup scan regardless of config
npm run watch-agents /Users/you/projects/my-app --start-with-scan true

# Disable startup scan regardless of config
npm run watch-agents /Users/you/projects/my-app --start-with-scan false
```

#### Startup output

```
Base dir        : /Users/you/projects/AI/AI-Ops-Nexus
Project         : my-app -> /Users/you/projects/AI/AI-Ops-Nexus/my-app
Patterns        : *.md, *.mdc
Start-with-scan : true
Watching under  : /Users/you/projects/my-app

Watcher ready.

[copied & linked] /Users/you/projects/my-app/CLAUDE.md -> /Users/you/projects/AI/AI-Ops-Nexus/my-app/CLAUDE.md
[copied & linked] /Users/you/projects/my-app/.claude/agents.md -> /Users/you/projects/AI/AI-Ops-Nexus/my-app/.claude/agents.md
```

#### Behavior

- Files already managed (symlinks) are **silently skipped** — no double-processing
- `node_modules` is always ignored
- The full relative path from the project root is preserved in `baseDir`
- Live file additions and changes are detected and processed automatically after startup

---

## Restore

`restore.js` re-creates symlinks in a project pointing to the files already stored in `baseDir`. Use this when:
- Setting up a freshly cloned project where symlinks don't exist yet
- The symlinks were broken or deleted
- You want to re-link after manually editing files in `baseDir`

### How it works

1. **Clean** — recursively removes all matching files (both regular files and existing symlinks) from `<targetProjectPath>`, using the `fileToWatch` patterns from config
2. **Symlink** — walks `baseDir/<folder>` and creates a symlink at `<targetProjectPath>/<relPath>` for every matching file found

### Usage

```bash
node restore.js <targetProjectPath> <folder>
```

| Argument              | Description                                                                       |
|-----------------------|-----------------------------------------------------------------------------------|
| `<targetProjectPath>` | Absolute path to the project where symlinks should be created                     |
| `<folder>`            | Name of the subfolder inside `baseDir` to read from (typically the project name)  |

### Example

```bash
node restore.js /Users/you/projects/my-app my-app
```

### Output

```
Cleaning existing md files from target...
[removed] /Users/you/projects/my-app/CLAUDE.md

Creating symlinks...
[linked] /Users/you/projects/my-app/CLAUDE.md -> /Users/you/projects/AI/AI-Ops-Nexus/my-app/CLAUDE.md
[linked] /Users/you/projects/my-app/.claude/agents.md -> /Users/you/projects/AI/AI-Ops-Nexus/my-app/.claude/agents.md

Done. Symlinked files from /Users/you/projects/AI/AI-Ops-Nexus/my-app into /Users/you/projects/my-app
```

---

## Folder Structure

Given a project at `/projects/my-app` with these files:

```
my-app/
├── CLAUDE.md
└── .claude/
    ├── agents.md
    └── agent-memory/
        └── unit-test-generator/
            └── MEMORY.md
```

After the watcher runs, `baseDir` contains the real files:

```
AI-Ops-Nexus/
└── my-app/
    ├── CLAUDE.md
    └── .claude/
        ├── agents.md
        └── agent-memory/
            └── unit-test-generator/
                └── MEMORY.md
```

And the project contains symlinks at the same relative paths:

```
my-app/
├── CLAUDE.md              -> /AI-Ops-Nexus/my-app/CLAUDE.md
└── .claude/
    ├── agents.md          -> /AI-Ops-Nexus/my-app/.claude/agents.md
    └── agent-memory/
        └── unit-test-generator/
            └── MEMORY.md  -> /AI-Ops-Nexus/my-app/.claude/agent-memory/unit-test-generator/MEMORY.md
```

---

## Notes

- **Symlinks are transparent** — Claude Code and other AI tools read through symlinks, so instruction files work exactly as if they were regular files in the project
- **Edits go directly to `baseDir`** — editing a file through its symlink modifies the centralized copy
- **Multiple projects** — run a separate watcher instance per project; each gets its own subfolder under `baseDir`
- **`node_modules` is always ignored** by both the watcher and restore
