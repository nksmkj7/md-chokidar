#!/usr/bin/env node

const path = require('path');
const fs = require('fs');
const { spawn, spawnSync } = require('child_process');
const prompts = require('prompts');
const pc = require('picocolors');

const { loadConfig, setProjectWatchFiles } = require('./lib/config');
const { getStatus, stopProcess, RUN_DIR } = require('./lib/pid');
const { findMatchingFiles, linkFile } = require('./lib/linker');
const { getTrackedRelPaths } = require('./lib/git');

const INDEX_JS = path.join(__dirname, 'index.js');
const RESTORE_JS = path.join(__dirname, 'restore.js');

function heading(text) {
  const line = '─'.repeat(text.length + 4);
  console.log(pc.cyan(line));
  console.log(pc.cyan('  ') + pc.bold(text));
  console.log(pc.cyan(line));
}

function statusBadge(running) {
  return running ? pc.green('● running') : pc.dim('○ stopped');
}

async function selectProject(projects) {
  const choices = projects.map((p) => {
    const watch = getStatus(p.name, 'watch');
    return {
      title: `${p.name}  ${watch.running ? pc.green('●') : pc.dim('○')}`,
      description: p.path,
      value: p,
    };
  });
  choices.push({ title: pc.dim('Exit'), value: null });

  const { project } = await prompts(
    {
      type: 'select',
      name: 'project',
      message: 'Select a project',
      choices,
    },
    { onCancel: () => process.exit(0) }
  );
  return project;
}

async function selectAction(project) {
  const watch = getStatus(project.name, 'watch');
  const restore = getStatus(project.name, 'restore');

  console.log();
  console.log(pc.bold(project.name) + pc.dim(`  (${project.path})`));
  console.log(`  Watch   : ${statusBadge(watch.running)}${watch.running ? pc.dim(` pid ${watch.pid}`) : ''}`);
  console.log(`  Restore : ${statusBadge(restore.running)}${restore.running ? pc.dim(` pid ${restore.pid}`) : ''}`);
  console.log(`  Watching: ${project.watchFiles && project.watchFiles.length ? pc.dim(`${project.watchFiles.length} explicit file(s)`) : pc.dim('all files matching patterns')}`);
  console.log();

  const choices = [];
  if (watch.running) {
    choices.push({ title: 'Stop watch', value: 'stop-watch' });
  } else {
    choices.push({ title: 'Start watch', value: 'start-watch' });
  }
  if (restore.running) {
    choices.push({ title: pc.dim('Restore already in progress'), value: 'noop-restore', disabled: true });
  } else {
    choices.push({ title: 'Run restore', value: 'run-restore' });
  }
  choices.push({ title: 'Link files', value: 'link-files' });
  choices.push({ title: 'Select files to watch', value: 'select-watch-files' });
  choices.push({ title: 'Back', value: 'back' });

  const { action } = await prompts(
    { type: 'select', name: 'action', message: 'Choose an action', choices },
    { onCancel: () => process.exit(0) }
  );
  return action;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function startWatch(project) {
  const status = getStatus(project.name, 'watch');
  if (status.running) {
    console.log(pc.red(`✗ watch is already running for "${project.name}" (pid ${status.pid})`));
    return;
  }

  fs.mkdirSync(RUN_DIR, { recursive: true });
  const logFile = path.join(RUN_DIR, `${project.name}.watch.log`);
  const out = fs.openSync(logFile, 'a');

  const args = [INDEX_JS, project.path, '--name', project.name];
  if (project.fileToWatch && project.fileToWatch.length) {
    args.push('--watch-for', project.fileToWatch.join(','));
  }
  if (typeof project.startWithScan === 'boolean') {
    args.push('--start-with-scan', String(project.startWithScan));
  }
  if (typeof project.deleteOriginal === 'boolean') {
    args.push('--delete-original', String(project.deleteOriginal));
  }
  if (project.watchFiles && project.watchFiles.length) {
    const watchFilesFile = path.join(RUN_DIR, `${project.name}.watch-files.json`);
    fs.writeFileSync(watchFilesFile, JSON.stringify(project.watchFiles));
    args.push('--watch-files-file', watchFilesFile);
  }

  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: ['ignore', out, out],
  });
  child.unref();

  // Give the child a moment to acquire its lock (or fail because one is
  // already held) before trusting that the watch actually started.
  await sleep(500);
  const confirmed = getStatus(project.name, 'watch');
  if (confirmed.running && confirmed.pid === child.pid) {
    console.log(pc.green(`✓ watch started for "${project.name}" (pid ${child.pid})`));
    console.log(pc.dim(`  logs: ${logFile}`));
  } else {
    console.log(pc.red(`✗ watch failed to start for "${project.name}" — see ${logFile}`));
  }
}

function stopWatch(project) {
  const stopped = stopProcess(project.name, 'watch');
  if (stopped) {
    console.log(pc.green(`✓ stop signal sent to watch for "${project.name}"`));
  } else {
    console.log(pc.yellow(`! watch is not running for "${project.name}"`));
  }
}

async function linkFiles(project, baseDir) {
  const patterns = project.fileToWatch || [];
  if (!patterns.length) {
    console.log(pc.yellow('! no file patterns configured for this project'));
    return;
  }

  let all = findMatchingFiles(project.path, patterns, { baseDir, projectName: project.name });
  if (!all.length) {
    console.log(pc.dim('No files matching the configured patterns were found.'));
    return;
  }

  const trackedRelPaths = getTrackedRelPaths(project.path);
  if (trackedRelPaths) {
    const { filter } = await prompts(
      {
        type: 'select',
        name: 'filter',
        message: 'Which files do you want to see?',
        choices: [
          { title: 'All matching files', value: 'all' },
          { title: 'Only files not committed to git yet', value: 'uncommitted' },
        ],
      },
      { onCancel: () => process.exit(0) }
    );
    if (filter === undefined) return;
    if (filter === 'uncommitted') {
      all = all.filter((f) => !trackedRelPaths.has(f.relPath));
      if (!all.length) {
        console.log(pc.dim('No uncommitted files matching the configured patterns were found.'));
        return;
      }
    }
  }

  const unlinked = all.filter((f) => !f.isSymlink);
  if (!unlinked.length) {
    console.log(pc.dim(`Found ${all.length} matching file(s), but all are already linked.`));
    return;
  }

  const ALL = '__ALL__';
  const choices = [
    { title: pc.bold(`All unlinked files (${unlinked.length})`), value: ALL },
    ...all.map((f) =>
      f.isSymlink
        ? { title: pc.dim(`${f.relPath} (already linked)`), value: f.path, disabled: true }
        : { title: f.relPath, value: f.path }
    ),
  ];

  const { files } = await prompts(
    {
      type: 'multiselect',
      name: 'files',
      message: `Select files to copy & symlink (${all.length} matched, ${unlinked.length} unlinked)`,
      choices,
      hint: '- space to select, a to select all, return to submit',
    },
    { onCancel: () => process.exit(0) }
  );

  if (!files || !files.length) {
    console.log(pc.dim('No files selected.'));
    return;
  }

  const selectedPaths = files.includes(ALL) ? unlinked.map((f) => f.path) : files;

  const { deleteOriginal } = await prompts(
    {
      type: 'select',
      name: 'deleteOriginal',
      message: 'What should happen to the original files?',
      choices: [
        { title: 'Keep originals in place (symlink lives in baseDir)', value: false },
        { title: 'Delete originals (classic: symlink at source, real file in baseDir)', value: true },
      ],
    },
    { onCancel: () => process.exit(0) }
  );
  if (deleteOriginal === undefined) return;

  for (const filePath of selectedPaths) {
    linkFile(filePath, baseDir, project.name, project.path, deleteOriginal);
  }
  console.log(pc.green(`✓ linked ${selectedPaths.length} file(s) for "${project.name}"`));
}

async function selectFilesToWatch(project) {
  const patterns = project.fileToWatch || [];
  if (!patterns.length) {
    console.log(pc.yellow('! no file patterns configured for this project'));
    return;
  }

  const all = findMatchingFiles(project.path, patterns);
  if (!all.length) {
    console.log(pc.dim('No files matching the configured patterns were found.'));
    return;
  }

  const currentlyWatched = new Set(project.watchFiles || []);
  const ALL = '__ALL__';
  const choices = [
    { title: pc.bold(`All matching files (${all.length}) — clears the restriction`), value: ALL },
    ...all.map((f) => ({ title: f.relPath, value: f.relPath, selected: currentlyWatched.has(f.relPath) })),
  ];

  const { files } = await prompts(
    {
      type: 'multiselect',
      name: 'files',
      message: 'Select which files the background watcher should watch',
      choices,
      hint: '- space to select, a to select all, return to submit',
    },
    { onCancel: () => process.exit(0) }
  );

  if (!files) return;

  if (files.includes(ALL) || !files.length) {
    setProjectWatchFiles(project.name, null);
    project.watchFiles = undefined; // keep the in-memory project object in sync for this session
    console.log(pc.green(`✓ "${project.name}" will now watch all files matching its patterns`));
  } else {
    setProjectWatchFiles(project.name, files);
    project.watchFiles = files;
    console.log(pc.green(`✓ "${project.name}" scoped to ${files.length} explicit file(s)`));
  }

  const status = getStatus(project.name, 'watch');
  if (status.running) {
    console.log(pc.yellow('! watch is already running — restart it for this change to take effect'));
  }
}

function runRestore(project) {
  const status = getStatus(project.name, 'restore');
  if (status.running) {
    console.log(pc.red(`✗ restore is already running for "${project.name}" (pid ${status.pid})`));
    return;
  }

  console.log(pc.cyan(`▸ running restore for "${project.name}"...`));
  const result = spawnSync(process.execPath, [RESTORE_JS, project.path, project.name], {
    stdio: 'inherit',
  });
  if (result.status === 0) {
    console.log(pc.green(`✓ restore finished for "${project.name}"`));
  } else {
    console.log(pc.red(`✗ restore failed for "${project.name}"`));
  }
}

async function main() {
  let config;
  try {
    config = loadConfig();
  } catch (e) {
    console.error(pc.red(`✗ ${e.message}`));
    process.exit(1);
  }

  if (!config.projects.length) {
    console.error(pc.red('✗ No projects configured.'));
    console.log(pc.dim('  Add a "projects" array to md-chokidar.config.json, e.g.:'));
    console.log(pc.dim('  { "name": "my-app", "path": "/absolute/path/to/my-app" }'));
    process.exit(1);
  }

  console.clear();
  heading('md-chokidar');

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const project = await selectProject(config.projects);
    if (!project) break;

    // eslint-disable-next-line no-constant-condition
    while (true) {
      const action = await selectAction(project);
      if (action === 'start-watch') await startWatch(project);
      else if (action === 'stop-watch') stopWatch(project);
      else if (action === 'run-restore') runRestore(project);
      else if (action === 'link-files') await linkFiles(project, config.baseDir);
      else if (action === 'select-watch-files') await selectFilesToWatch(project);
      else break; // back
    }
  }

  console.log(pc.dim('bye.'));
}

main();
