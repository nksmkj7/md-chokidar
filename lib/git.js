const { execFileSync } = require('child_process');

/**
 * Returns the set of relative paths tracked by git in cwd (i.e. already
 * committed at least once), or null if cwd isn't a git repo / git isn't
 * available.
 */
function getTrackedRelPaths(cwd) {
  try {
    const out = execFileSync('git', ['ls-files'], { cwd, encoding: 'utf8' });
    return new Set(out.split('\n').filter(Boolean));
  } catch {
    return null;
  }
}

module.exports = { getTrackedRelPaths };
