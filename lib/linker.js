const fs = require('fs');
const path = require('path');

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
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

function globToRegex(pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escaped.replace(/\*/g, '.*')}$`);
}

function matchesPattern(filePath, patternRegexes) {
  return patternRegexes.some((re) => re.test(path.basename(filePath)));
}

function destPathFor(sourcePath, baseDir, projectName, targetDir) {
  const relPath = path.relative(targetDir, sourcePath);
  return path.join(baseDir, projectName, relPath);
}

/**
 * A file counts as "already linked" if either:
 *  - the source itself is a symlink (delete-mode: original was replaced), or
 *  - baseDir already has a symlink at the mirrored path pointing back at this source (keep-mode).
 */
function isAlreadyLinked(fullPath, lstat, baseDir, projectName, targetDir) {
  if (lstat.isSymbolicLink()) return true;
  if (!baseDir || !projectName) return false;

  const destPath = destPathFor(fullPath, baseDir, projectName, targetDir);
  try {
    const destLstat = fs.lstatSync(destPath);
    if (!destLstat.isSymbolicLink()) return false;
    const resolvedTarget = path.resolve(path.dirname(destPath), fs.readlinkSync(destPath));
    return resolvedTarget === path.resolve(fullPath);
  } catch {
    return false;
  }
}

/**
 * Recursively find files under targetDir matching the given glob patterns.
 * Returns [{ path, relPath, isSymlink }]. Skips node_modules.
 * Pass { baseDir, projectName } so already-linked (keep-mode) files are detected correctly.
 */
function findMatchingFiles(targetDir, patterns, opts = {}) {
  const { baseDir, projectName } = opts;
  const patternRegexes = patterns.map(globToRegex);
  const results = [];

  function walk(dir) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!/node_modules/.test(fullPath)) walk(fullPath);
      } else if (matchesPattern(fullPath, patternRegexes)) {
        let lstat;
        try { lstat = fs.lstatSync(fullPath); } catch { continue; }
        results.push({
          path: fullPath,
          relPath: path.relative(targetDir, fullPath),
          isSymlink: isAlreadyLinked(fullPath, lstat, baseDir, projectName, targetDir),
        });
      }
    }
  }

  walk(targetDir);
  return results;
}

/**
 * "Delete" mode: copy file to baseDir/projectName/<relative-path>, remove the
 * original, and create a symlink at the original path pointing to the copy.
 * Skips files that are already symlinks (already managed).
 */
function copyMd(sourcePath, baseDir, projectName, targetDir) {
  let lstat;
  try { lstat = fs.lstatSync(sourcePath); } catch { return; }
  if (lstat.isSymbolicLink()) return;

  const destPath = destPathFor(sourcePath, baseDir, projectName, targetDir);

  if (fs.existsSync(destPath)) {
    console.error(`[skipped] ${sourcePath}: destination already exists at ${destPath} (refusing to overwrite)`);
    return;
  }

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
 * "Keep" mode: leave the original file untouched at its source location and
 * create a symlink at baseDir/projectName/<relative-path> pointing back to it.
 */
function linkExisting(sourcePath, baseDir, projectName, targetDir) {
  let lstat;
  try { lstat = fs.lstatSync(sourcePath); } catch { return; }
  if (lstat.isSymbolicLink()) return;

  const destPath = destPathFor(sourcePath, baseDir, projectName, targetDir);

  if (fs.existsSync(destPath) || isSymlinkAt(destPath)) {
    try {
      const resolvedTarget = path.resolve(path.dirname(destPath), fs.readlinkSync(destPath));
      if (resolvedTarget === path.resolve(sourcePath)) return; // already linked, nothing to do
    } catch { /* destPath exists but isn't a symlink (or unreadable) — fall through to conflict */ }
    console.error(`[skipped] ${sourcePath}: destination already exists at ${destPath} (refusing to overwrite)`);
    return;
  }

  try {
    ensureDir(path.dirname(destPath));
    fs.symlinkSync(path.resolve(sourcePath), destPath);
    console.log(`[linked] ${destPath} -> ${sourcePath}`);
  } catch (e) {
    console.error(`[error] failed to link ${sourcePath}: ${e.message}`);
  }
}

function isSymlinkAt(p) {
  try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; }
}

/**
 * Mirror a path from one side of a link pair to the other:
 *  - a path under targetDir mirrors to baseDir/projectName/<relative-path>
 *  - a path under baseDir/projectName mirrors to targetDir/<relative-path>
 * Returns null if filePath isn't under either root.
 */
function mirrorPath(filePath, baseDir, projectName, targetDir) {
  const resolved = path.resolve(filePath);
  const resolvedTarget = path.resolve(targetDir);
  const resolvedProjectDir = path.resolve(baseDir, projectName);

  if (resolved === resolvedTarget || resolved.startsWith(resolvedTarget + path.sep)) {
    return path.join(resolvedProjectDir, path.relative(resolvedTarget, resolved));
  }
  if (resolved === resolvedProjectDir || resolved.startsWith(resolvedProjectDir + path.sep)) {
    return path.join(resolvedTarget, path.relative(resolvedProjectDir, resolved));
  }
  return null;
}

/**
 * True if p is a symlink whose target no longer exists.
 */
function isDanglingSymlink(p) {
  let lstat;
  try { lstat = fs.lstatSync(p); } catch { return false; }
  if (!lstat.isSymbolicLink()) return false;
  return !fs.existsSync(p); // existsSync follows the link; false means the target is missing
}

/**
 * If p is a dangling symlink, remove it and report true.
 */
function cleanupIfDangling(p) {
  if (!p || !isDanglingSymlink(p)) return false;
  try {
    fs.unlinkSync(p);
    console.log(`[cleanup] removed dangling symlink: ${p}`);
    return true;
  } catch (e) {
    console.error(`[error] failed to remove dangling symlink ${p}: ${e.message}`);
    return false;
  }
}

/**
 * Dispatch to "delete" (classic: source becomes a symlink, real file moves to
 * baseDir) or "keep" (source stays a real file, baseDir gets a symlink to it).
 */
function linkFile(sourcePath, baseDir, projectName, targetDir, deleteOriginal) {
  return deleteOriginal
    ? copyMd(sourcePath, baseDir, projectName, targetDir)
    : linkExisting(sourcePath, baseDir, projectName, targetDir);
}

module.exports = {
  ensureDir,
  getProjectNameFromPath,
  globToRegex,
  matchesPattern,
  findMatchingFiles,
  copyMd,
  linkExisting,
  linkFile,
  mirrorPath,
  isDanglingSymlink,
  cleanupIfDangling,
};
