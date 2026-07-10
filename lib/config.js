const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, '..', 'md-chokidar.config.json');

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    throw new Error(`Config file not found: ${CONFIG_PATH}`);
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (e) {
    throw new Error(`Failed to parse config file: ${e.message}`);
  }
  if (!raw.baseDir) {
    throw new Error('Config error: "baseDir" is required in md-chokidar.config.json');
  }

  const rawProjects = Array.isArray(raw.projects) ? raw.projects : [];
  const projects = rawProjects.map((p) => {
    if (!p || !p.path) {
      throw new Error(`Config error: each entry in "projects" needs a "path" (got ${JSON.stringify(p)})`);
    }
    const resolvedPath = path.resolve(p.path);
    const name = p.name || resolvedPath.split(path.sep).filter(Boolean).pop();
    return {
      name,
      path: resolvedPath,
      fileToWatch: Array.isArray(p.fileToWatch) ? p.fileToWatch : raw.fileToWatch,
      startWithScan: typeof p.startWithScan === 'boolean' ? p.startWithScan : raw.startWithScan,
      deleteOriginal: typeof p.deleteOriginal === 'boolean' ? p.deleteOriginal : raw.deleteOriginal,
      watchFiles: Array.isArray(p.watchFiles) ? p.watchFiles : undefined,
    };
  });

  return { ...raw, projects };
}

/**
 * Persist which specific files (relative to the project path) the watcher
 * should be scoped to, by name-matching against the raw "projects" entries.
 * Pass an empty array or null to clear the restriction (watch everything
 * matching fileToWatch again). Preserves the rest of the file untouched.
 */
function setProjectWatchFiles(projectName, relPaths) {
  const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  const rawProjects = Array.isArray(raw.projects) ? raw.projects : [];
  const entry = rawProjects.find((p) => (p.name || path.resolve(p.path).split(path.sep).filter(Boolean).pop()) === projectName);
  if (!entry) {
    throw new Error(`Config error: no project named "${projectName}" found in ${CONFIG_PATH}`);
  }

  if (relPaths && relPaths.length) {
    entry.watchFiles = relPaths;
  } else {
    delete entry.watchFiles;
  }

  fs.writeFileSync(CONFIG_PATH, JSON.stringify(raw, null, 2) + '\n');
}

module.exports = { loadConfig, setProjectWatchFiles, CONFIG_PATH };
