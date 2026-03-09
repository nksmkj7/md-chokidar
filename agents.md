# md-chokidar

Agent rules for this project.

## Rules

### Project name

- **Project name** is derived from the path argument given to the script.
- Take the path, normalize it (resolve and split by `/`), and use the **last segment** as the project name.
- Example: path `/Users/me/projects/MyApp` → project name `MyApp`.

### Module name

- **Module name** is derived from the path of the `agents.md` file.
- It is the **folder name that directly contains** `agents.md` (i.e. the parent directory’s basename).
- Example: `.../src/banner/agents.md` → module name `banner`.
