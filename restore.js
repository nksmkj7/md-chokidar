#!/usr/bin/env node

const path = require('path');
const fs = require('fs');
const { acquireLock } = require('./lib/pid');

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

const targetProjectPath = process.argv[2];
const folder = process.argv[3];

if (!targetProjectPath || !folder) {
  console.log('Usage: node restore.js <targetProjectPath> <folder>');
  console.log('  <targetProjectPath>  path to the project to restore files into');
  console.log('  <folder>             subfolder name inside baseDir to read from');
  process.exit(1);
}

const config = loadConfig();
const baseDir = config.baseDir;
if (!baseDir) {
  console.error('Config error: "baseDir" is required in md-chokidar.config.json');
  process.exit(1);
}

const sourceDir = path.join(baseDir, folder);
if (!fs.existsSync(sourceDir)) {
  console.error(`Source not found: ${sourceDir}`);
  process.exit(1);
}

try {
  acquireLock(folder, 'restore');
} catch (e) {
  if (e.code === 'ALREADY_RUNNING') {
    console.error(`[error] ${e.message}`);
    process.exit(1);
  }
  throw e;
}

const patterns = Array.isArray(config.fileToWatch) ? config.fileToWatch : [];
const patternRegexes = patterns.map(p => {
  const escaped = p.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escaped.replace(/\*/g, '.*')}$`);
});

function matchesPattern(filePath) {
  return patternRegexes.some(re => re.test(path.basename(filePath)));
}

/**
 * Walk sourceDir (baseDir/folder) and, for each matching entry, either:
 *  - re-point the target at it (entry is a real file: "delete" mode — the
 *    target should be a symlink to this real content), or
 *  - leave the target alone (entry is itself a symlink: "keep" mode — the
 *    target already holds the real file; baseDir only mirrors it, so
 *    deleting/replacing the target here would destroy the only real copy).
 * Only paths that actually exist in sourceDir are touched — nothing in the
 * target tree is blanket-cleaned up front.
 */
function restoreDir(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const srcPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      restoreDir(srcPath);
      continue;
    }
    if (!matchesPattern(entry.name)) continue;

    const relPath = path.relative(sourceDir, srcPath);
    const destPath = path.join(targetProjectPath, relPath);

    if (entry.isSymbolicLink()) {
      if (!fs.existsSync(destPath)) {
        console.error(`[warning] ${destPath}: missing, but baseDir only has a symlink here (keep-mode) — no real content to restore from`);
      }
      continue;
    }

    try {
      const destLstat = fs.lstatSync(destPath);
      if (destLstat.isSymbolicLink() || destLstat.isFile()) {
        fs.unlinkSync(destPath);
        console.log(`[removed] ${destPath}`);
      }
    } catch { /* doesn't exist yet, nothing to remove */ }

    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.symlinkSync(path.resolve(srcPath), destPath);
    console.log(`[linked] ${destPath} -> ${srcPath}`);
  }
}

console.log('Restoring symlinks...');
restoreDir(sourceDir);
console.log(`\nDone. Symlinked files from ${sourceDir} into ${targetProjectPath}`);
