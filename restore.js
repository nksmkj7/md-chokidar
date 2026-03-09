#!/usr/bin/env node

const path = require('path');
const fs = require('fs');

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

const patterns = Array.isArray(config.fileToWatch) ? config.fileToWatch : [];
const patternRegexes = patterns.map(p => {
  const escaped = p.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escaped.replace(/\*/g, '.*')}$`);
});

function matchesPattern(filePath) {
  return patternRegexes.some(re => re.test(path.basename(filePath)));
}

// Step 1: remove all matching files (regular or symlink) from target
function cleanDir(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory() && !/node_modules/.test(fullPath)) {
      cleanDir(fullPath);
    } else if (matchesPattern(entry.name)) {
      try { fs.unlinkSync(fullPath); console.log(`[removed] ${fullPath}`); } catch { /* skip */ }
    }
  }
}

// Step 2: create symlinks from baseDir into target
function restoreDir(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const srcPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      restoreDir(srcPath);
    } else if (entry.isFile() && matchesPattern(entry.name)) {
      const relPath = path.relative(sourceDir, srcPath);
      const destPath = path.join(targetProjectPath, relPath);
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.symlinkSync(path.resolve(srcPath), destPath);
      console.log(`[linked] ${destPath} -> ${srcPath}`);
    }
  }
}

console.log('Cleaning existing md files from target...');
cleanDir(targetProjectPath);

console.log('\nCreating symlinks...');
restoreDir(sourceDir);
console.log(`\nDone. Symlinked files from ${sourceDir} into ${targetProjectPath}`);
