const fs = require('fs');
const path = require('path');

const RUN_DIR = path.join(__dirname, '..', '.run');

function ensureRunDir() {
  fs.mkdirSync(RUN_DIR, { recursive: true });
}

function pidFilePath(projectName, action) {
  return path.join(RUN_DIR, `${projectName}.${action}.pid`);
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readPid(file) {
  try {
    const pid = parseInt(fs.readFileSync(file, 'utf8').trim(), 10);
    return Number.isInteger(pid) ? pid : null;
  } catch {
    return null;
  }
}

/**
 * Throws with err.code === 'ALREADY_RUNNING' if a live process already holds
 * this lock. Otherwise writes the current pid and registers cleanup so the
 * lock is released on normal exit or SIGINT/SIGTERM.
 */
function acquireLock(projectName, action) {
  ensureRunDir();
  const file = pidFilePath(projectName, action);
  const existingPid = readPid(file);
  if (existingPid && isAlive(existingPid)) {
    const err = new Error(`${action} is already running for "${projectName}" (pid ${existingPid})`);
    err.code = 'ALREADY_RUNNING';
    err.pid = existingPid;
    throw err;
  }
  fs.writeFileSync(file, String(process.pid));

  const release = () => {
    if (readPid(file) === process.pid) {
      try { fs.unlinkSync(file); } catch { /* already gone */ }
    }
  };
  process.on('exit', release);
  process.on('SIGINT', () => { release(); process.exit(0); });
  process.on('SIGTERM', () => { release(); process.exit(0); });

  return file;
}

function getStatus(projectName, action) {
  const pid = readPid(pidFilePath(projectName, action));
  if (pid && isAlive(pid)) return { running: true, pid };
  return { running: false, pid: null };
}

function stopProcess(projectName, action) {
  const file = pidFilePath(projectName, action);
  const pid = readPid(file);
  if (!pid || !isAlive(pid)) return false;
  process.kill(pid, 'SIGTERM');
  return true;
}

module.exports = { RUN_DIR, pidFilePath, isAlive, readPid, acquireLock, getStatus, stopProcess };
