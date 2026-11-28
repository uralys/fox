// -----------------------------------------------------------------------------

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import chokidar from 'chokidar';
import keypress from 'keypress';
import shelljs from 'shelljs';
import { foxLogger, godotLogger } from './logger.js';

// -----------------------------------------------------------------------------

let childProcess = null;
const HOT_RELOAD_TRIGGER = '.hot-reload';
const WINDOW_STATE_FILE = '.window-state';

// -----------------------------------------------------------------------------

const hotReload = (changedPath) => {
  godotLogger.log(`hot reload: ${changedPath}`);
  writeFileSync(HOT_RELOAD_TRIGGER, changedPath);
};

const restart = (godotPath, params, config) => {
  shelljs.exec('clear');

  if (childProcess) {
    childProcess.kill();
  }

  start(godotPath, params, config);
};

// -----------------------------------------------------------------------------

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

// The run's env, as `fox switch` wrote it in override.cfg: a debug run and a
// release run each keep their own window.
const readEnv = () => {
  if (!existsSync('override.cfg')) return null;
  const match = readFileSync('override.cfg', 'utf8').match(/^env\s*=\s*"([^"]*)"/m);
  return match ? match[1] : null;
};

const resolutionKeyOf = (params, resolutions = {}) =>
  params.map((param) => param.replace(/^--/, '')).find((key) => resolutions[key]);

// One saved window per env and resolution profile: `--steamdeck` keeps its own,
// separate from the default run.
const windowStateKey = (params, config) =>
  [readEnv() || 'default', resolutionKeyOf(params, config.resolutions) || 'default'].join(':');

const readWindowState = (key) => readJson(WINDOW_STATE_FILE)?.[key] || null;

// -----------------------------------------------------------------------------

const start = (godotPath, params, config) => {
  godotLogger.reset();
  godotLogger.log('Starting game');
  const { resolution: defaultResolution, resolutions = {} } = config;

  // `resolution` (singular) is the default windowed size, always applied.
  // `--steamdeck` / `--desktop` override it by selecting from config.resolutions.
  // The window the previous run was left in (WindowState autoload) wins over both.
  let resolution = defaultResolution || null;
  const parameters = params.filter((param) => {
    const key = param.replace(/^--/, '');
    if (resolutions[key]) {
      resolution = resolutions[key];
      return false;
    }
    return true;
  });

  // A saved window is restored by the WindowState autoload itself (see
  // window-state.gd for why the command line cannot do it): only its screen is
  // passed, centered there, so it does not open on another screen first.
  const stateKey = windowStateKey(params, config);
  const saved = readWindowState(stateKey);
  const position = saved ? 'center' : config.position;
  const screen = saved?.screen ?? config.screen;

  if (saved) {
    godotLogger.data({ window: `${stateKey}: ${resolution} at ${position}, screen ${screen}` });
  }

  if (resolution) {
    parameters.push('--windowed', '--resolution', resolution);
  }

  if (screen !== undefined && screen !== null && screen !== '') {
    parameters.push('--screen', String(screen));
  }

  // `position: "center"` lets Godot center the window on the primary screen (its
  // default when no --position is passed) instead of forcing absolute coordinates.
  if (position && position !== 'center') {
    parameters.push('--position', position);
  }

  childProcess = spawn(godotPath, parameters, {
    stdio: 'inherit',
    env: {
      ...process.env,
      FOX_WINDOW_STATE: path.resolve(WINDOW_STATE_FILE),
      FOX_WINDOW_STATE_KEY: stateKey,
    },
  });
};

// -----------------------------------------------------------------------------

const runGame = (godotPath, params, config) => {
  keypress(process.stdin);

  process.stdin.setRawMode(true);

  const ignoredFolders = ['.worktrees', ...(config.ignored || [])].map((folder) =>
    folder.replace(/^\.\//, '').replace(/\/+$/, ''),
  );

  const isIgnoredFolder = (path) => ignoredFolders.some((folder) => path === folder || path.includes(`${folder}/`));

  // chokidar holds one fs.watch handle per directory: dot folders (.git, .godot,
  // .pnpm-store...) and node_modules must be pruned as directories, or a big
  // package store alone exhausts the file descriptors (EMFILE).
  const isPrunedSegment = (segment) => segment === 'node_modules' || (segment.startsWith('.') && segment !== '.');
  const isInPrunedFolder = (path) => path.split('/').some(isPrunedSegment);

  const watcher = chokidar.watch('.', {
    ignored: (path, stats) => {
      if (isIgnoredFolder(path) || isInPrunedFolder(path)) return true;

      if (!stats) return false;

      const validExtensions = ['.gd', '.tscn', '.cfg', '.json', '.yml'];
      const isWantedFile = validExtensions.some((ext) => path.endsWith(ext));

      return stats.isFile() && !isWantedFile;
    },
  });

  const resolutionKey = resolutionKeyOf(params, config.resolutions);

  godotLogger.data({
    position: config.position || config.screen,
    resolution: resolutionKey
      ? `${resolutionKey} (${config.resolutions[resolutionKey]})`
      : config.resolution || 'project.godot default',
    watching: '.gd .tscn .cfg .json .yml',
    ignoring: ['node_modules/', '.*/', ...ignoredFolders.map((folder) => `${folder}/`)].join(' '),
    keys: 'r = full restart, ctrl+c = exit',
    hotReload: 'scene reload on file change',
  });

  start(godotPath, params, config);

  watcher.on('change', (path) => {
    hotReload(path);
  });

  process.stdin.on('keypress', (_ch, key) => {
    if (!key) {
      return;
    }

    if (key.name === 'r') {
      restart(godotPath, params, config);
    }

    if (key.name === 'c' && key.ctrl === true) {
      foxLogger.done('bye!');

      if (childProcess) {
        childProcess.kill();
      }

      process.exit(0);
    }
  });
};

// -----------------------------------------------------------------------------

export default runGame;
