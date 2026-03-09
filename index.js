#!/usr/bin/env node

const path = require('path');
const fs = require('fs');
const chokidar = require('chokidar');

const CONFIG_PATH = path.join(__dirname, 'md-chokidar.config.json');

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    console.error(`Config file not found: ${CONFIG_PATH}`);
    process.exit(1);
  }
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (e) {
    console.error(`Failed to parse config file: ${e.message}`);
    process.exit(1);
  }
}

/**
 * Path arg: last segment when split by '/' = project name.
 * Example: /Users/nikeshmkj/projects/AI/AI-Ops-Nexus/MyProject -> "MyProject"
 */
function getProjectNameFromPath(dirPath) {
  const normalized = path.resolve(dirPath).split(path.sep).join('/');
  const parts = normalized.split('/').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : path.basename(dirPath);
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function globToRegex(pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escaped.replace(/\*/g, '.*')}$`);
}

/**
 * Copy file to baseDir/projectName/<relative-path-from-targetDir>,
 * remove the original, and create a symlink at the original path to the copy.
 * Skips files that are already symlinks (already managed).
 */
function copyMd(sourcePath, baseDir, projectName, targetDir) {
  let lstat;
  try { lstat = fs.lstatSync(sourcePath); } catch { return; }
  if (lstat.isSymbolicLink()) return;

  const relPath = path.relative(targetDir, sourcePath);
  const destPath = path.join(baseDir, projectName, relPath);
  try {
    ensureDir(path.dirname(destPath));
    fs.copyFileSync(sourcePath, destPath);
    fs.unlinkSync(sourcePath);
    fs.symlinkSync(path.resolve(destPath), sourcePath);
    console.log(`[copied & linked] ${sourcePath} -> ${destPath}`);
  } catch (e) {
    console.error(`[error] failed to process ${sourcePath}: ${e.message}`);
  }
}

/**
 * Parse named CLI arguments from process.argv.
 * Supports:
 *   --watch-for <pattern>          comma-separated glob patterns
 *   --start-with-scan [true|false] scan existing files on startup (default true when flag is present)
 * First non-flag argument is treated as the target path.
 */
function parseArgs() {
  const args = process.argv.slice(2);
  const result = { path: null, watchFor: null, startWithScan: null };

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--watch-for' && i + 1 < args.length) {
      result.watchFor = args[++i];
    } else if (args[i] === '--start-with-scan') {
      const next = args[i + 1];
      if (next === 'false') { result.startWithScan = false; i++; }
      else if (next === 'true') { result.startWithScan = true; i++; }
      else { result.startWithScan = true; }
    } else if (!result.path && !args[i].startsWith('--')) {
      result.path = args[i];
    }
  }

  return result;
}

/**
 * Ensure baseDir and project folder exist; watch for files matching user-supplied patterns
 * and copy to baseDir/projectName/moduleName/<filename>
 */
function run() {
  const config = loadConfig();

  const baseDir = config.baseDir;
  if (!baseDir) {
    console.error('Config error: "baseDir" is required in md-chokidar.config.json');
    process.exit(1);
  }

  ensureDir(baseDir);

  const cliArgs = parseArgs();

  if (!cliArgs.path) {
    console.log('Usage: node index.js <path> --watch-for <patterns> [--start-with-scan [true|false]]');
    console.log('  <path>                last segment is the project name. Example: .../AI-Ops-Nexus/MyProject');
    console.log('  --watch-for           comma-separated glob patterns, e.g. "*.md,*.mdc"');
    console.log('                        (optional if "fileToWatch" is set in md-chokidar.config.json)');
    console.log('  --start-with-scan     scan existing files on startup (default: true)');
    console.log('                        pass "false" to disable: --start-with-scan false');
    process.exit(1);
  }

  const configPatterns = Array.isArray(config.fileToWatch) ? config.fileToWatch : [];
  const patterns = cliArgs.watchFor
    ? cliArgs.watchFor.split(',').map(p => p.trim()).filter(Boolean)
    : configPatterns.map(p => p.trim()).filter(Boolean);
  if (patterns.length === 0) {
    console.error('Error: no file patterns provided. Pass --watch-for <patterns> or set "fileToWatch" in md-chokidar.config.json');
    process.exit(1);
  }

  // CLI flag > config file > default (false)
  const startWithScan = cliArgs.startWithScan !== null
    ? cliArgs.startWithScan
    : (config.startWithScan === true);

  const targetDir = path.resolve(cliArgs.path);
  const projectName = getProjectNameFromPath(targetDir);
  const projectDir = path.join(baseDir, projectName);
  ensureDir(projectDir);

  const patternRegexes = patterns.map(globToRegex);

  const matchesPattern = (filePath) => {
    return patternRegexes.some(re => re.test(path.basename(filePath)));
  }

  console.log(`Base dir        : ${baseDir}`);
  console.log(`Project         : ${projectName} -> ${projectDir}`);
  console.log(`Patterns        : ${patterns.join(', ')}`);
  console.log(`Start-with-scan : ${startWithScan}`);
  console.log(`Watching under  : ${targetDir}\n`);

  function scanDir(dir) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!/node_modules/.test(fullPath)) scanDir(fullPath);
      } else if (matchesPattern(fullPath)) {
        copyMd(fullPath, baseDir, projectName, targetDir);
      }
    }
  }

  const watcher = chokidar.watch(targetDir, {
    ignored: /(^|[/\\])node_modules([/\\]|$)/,
    ignoreInitial: true,
    persistent: true,
    depth: 99,
  });

  watcher
    .on('add', (filePath) => {
      if (!matchesPattern(filePath)) return;
      copyMd(filePath, baseDir, projectName, targetDir);
    })
    .on('change', (filePath) => {
      if (!matchesPattern(filePath)) return;
      copyMd(filePath, baseDir, projectName, targetDir);
    })
    .on('unlink', (filePath) => {
      console.log(`[removed] ${filePath}`);
    })
    .once('ready', () => {
      console.log('Watcher ready.\n');
      if (startWithScan) scanDir(targetDir);
    })
    .on('error', (error) => {
      console.error('Watcher error:', error);
    });
}

run();

