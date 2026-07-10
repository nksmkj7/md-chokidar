#!/usr/bin/env node

const path = require('path');
const fs = require('fs');
const chokidar = require('chokidar');
const { acquireLock } = require('./lib/pid');
const { ensureDir, getProjectNameFromPath, globToRegex, matchesPattern, findMatchingFiles, linkFile, mirrorPath, cleanupIfDangling } = require('./lib/linker');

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
 * Parse named CLI arguments from process.argv.
 * Supports:
 *   --watch-for <pattern>          comma-separated glob patterns
 *   --start-with-scan [true|false] scan existing files on startup (default true when flag is present)
 * First non-flag argument is treated as the target path.
 */
function parseArgs() {
  const args = process.argv.slice(2);
  const result = { path: null, watchFor: null, startWithScan: null, name: null, deleteOriginal: null, watchFilesFile: null };

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--watch-for' && i + 1 < args.length) {
      result.watchFor = args[++i];
    } else if (args[i] === '--name' && i + 1 < args.length) {
      result.name = args[++i];
    } else if (args[i] === '--watch-files-file' && i + 1 < args.length) {
      result.watchFilesFile = args[++i];
    } else if (args[i] === '--start-with-scan') {
      const next = args[i + 1];
      if (next === 'false') { result.startWithScan = false; i++; }
      else if (next === 'true') { result.startWithScan = true; i++; }
      else { result.startWithScan = true; }
    } else if (args[i] === '--delete-original') {
      const next = args[i + 1];
      if (next === 'false') { result.deleteOriginal = false; i++; }
      else if (next === 'true') { result.deleteOriginal = true; i++; }
      else { result.deleteOriginal = true; }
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
    console.log('Usage: node index.js <path> --watch-for <patterns> [--start-with-scan [true|false]] [--name <name>]');
    console.log('  <path>                last segment is the project name. Example: .../AI-Ops-Nexus/MyProject');
    console.log('  --watch-for           comma-separated glob patterns, e.g. "*.md,*.mdc"');
    console.log('                        (optional if "fileToWatch" is set in md-chokidar.config.json)');
    console.log('  --start-with-scan     scan existing files on startup (default: true)');
    console.log('                        pass "false" to disable: --start-with-scan false');
    console.log('  --name                override the project name used for baseDir/lock (default: last path segment)');
    console.log('  --delete-original     replace originals with symlinks and move real files into baseDir (default: false)');
    console.log('                        pass "false" to keep originals in place and only symlink from baseDir');
    console.log('  --watch-files-file    path to a JSON file listing specific relative paths to watch/link, instead of every file matching the patterns');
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

  // CLI flag > config file > default (false) — keep originals in place unless asked to delete them
  const deleteOriginal = cliArgs.deleteOriginal !== null
    ? cliArgs.deleteOriginal
    : (config.deleteOriginal === true);

  const targetDir = path.resolve(cliArgs.path);
  const projectName = cliArgs.name || getProjectNameFromPath(targetDir);
  const projectDir = path.join(baseDir, projectName);
  ensureDir(projectDir);

  try {
    acquireLock(projectName, 'watch');
  } catch (e) {
    if (e.code === 'ALREADY_RUNNING') {
      console.error(`[error] ${e.message}`);
      process.exit(1);
    }
    throw e;
  }

  const patternRegexes = patterns.map(globToRegex);
  const isMatch = (filePath) => matchesPattern(filePath, patternRegexes);

  // Optional: restrict watching/linking to an explicit file list instead of
  // every file matching the patterns. Populated via the CLI's "Select files
  // to watch" action, which persists relative paths into the project's
  // config entry and passes them here as a JSON file.
  let restrictSet = null;
  if (cliArgs.watchFilesFile) {
    let relPaths;
    try {
      relPaths = JSON.parse(fs.readFileSync(cliArgs.watchFilesFile, 'utf8'));
    } catch (e) {
      console.error(`[error] failed to read --watch-files-file: ${e.message}`);
      process.exit(1);
    }
    restrictSet = new Set(relPaths.map((rp) => path.resolve(targetDir, rp)));
  }

  console.log(`Base dir        : ${baseDir}`);
  console.log(`Project         : ${projectName} -> ${projectDir}`);
  console.log(`Patterns        : ${patterns.join(', ')}`);
  console.log(`Start-with-scan : ${startWithScan}`);
  console.log(`Delete-original : ${deleteOriginal}`);
  console.log(`Watch files     : ${restrictSet ? `${restrictSet.size} explicit file(s)` : 'all matching patterns'}`);
  console.log(`Watching under  : ${targetDir}\n`);

  function scanDir(dir) {
    if (restrictSet) {
      [...restrictSet]
        .map((p) => ({ path: p, relPath: path.relative(targetDir, p) }))
        .filter((f) => fs.existsSync(f.path) && !fs.lstatSync(f.path).isSymbolicLink())
        .forEach((f) => linkFile(f.path, baseDir, projectName, targetDir, deleteOriginal));
      return;
    }
    findMatchingFiles(dir, patterns, { baseDir, projectName })
      .filter((f) => !f.isSymlink)
      .forEach((f) => linkFile(f.path, baseDir, projectName, targetDir, deleteOriginal));
  }

  const resolvedTargetDir = path.resolve(targetDir);
  const isUnderTargetDir = (filePath) => {
    const resolved = path.resolve(filePath);
    return resolved === resolvedTargetDir || resolved.startsWith(resolvedTargetDir + path.sep);
  };

  // Resolve filePath to its targetDir-side counterpart, whichever side it's on.
  const targetSideOf = (filePath) => {
    const resolved = path.resolve(filePath);
    return isUnderTargetDir(resolved) ? resolved : mirrorPath(resolved, baseDir, projectName, targetDir);
  };
  const inScope = (filePath) => {
    if (!restrictSet) return true;
    const targetSide = targetSideOf(filePath);
    return !!targetSide && restrictSet.has(path.resolve(targetSide));
  };

  // What to watch: either the whole source+baseDir trees (default), or just
  // the explicit files plus the whole baseDir tree (for delete-side cleanup).
  const watchPaths = restrictSet ? [...restrictSet, projectDir] : [targetDir, projectDir];

  const watcher = chokidar.watch(watchPaths, {
    ignored: /(^|[/\\])node_modules([/\\]|$)/,
    ignoreInitial: true,
    persistent: true,
    depth: 99,
  });

  watcher
    .on('add', (filePath) => {
      if (!isUnderTargetDir(filePath)) return; // baseDir only ever receives files via linkFile
      if (!isMatch(filePath)) return;
      if (!inScope(filePath)) return;
      linkFile(filePath, baseDir, projectName, targetDir, deleteOriginal);
    })
    .on('change', (filePath) => {
      if (!isUnderTargetDir(filePath)) return;
      if (!isMatch(filePath)) return;
      if (!inScope(filePath)) return;
      linkFile(filePath, baseDir, projectName, targetDir, deleteOriginal);
    })
    .on('unlink', (filePath) => {
      console.log(`[removed] ${filePath}`);
      if (!isMatch(filePath)) return;
      if (!inScope(filePath)) return;
      const mirrored = mirrorPath(filePath, baseDir, projectName, targetDir);
      cleanupIfDangling(mirrored);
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

