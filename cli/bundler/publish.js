// -----------------------------------------------------------------------------

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import inquirer from 'inquirer';
import shell from 'shelljs';

// -----------------------------------------------------------------------------

import { createLogger, foxLogger } from '../logger.js';
import { formatStamp, newestMtime, readBakedBundle } from './baked-bundle.js';
import exportBundle, { ALL, envChip, targetChip } from './export.js';
import unfoldBundles from './macos-bundle.js';
import { exportRoot, publishableEnvs, publishableTargets, readPublishConfig } from './publish-config.js';
import createSteamcmdLog from './steamcmd-log.js';
import { readProjectVersion } from './tag.js';

// -----------------------------------------------------------------------------

const steamLogger = createLogger({ name: 'Steam', color: 'magenta' });
const itchLogger = createLogger({ name: 'itch', color: 'purple' });

const STEAM_DIR = '_build/steam';

// -----------------------------------------------------------------------------

const vdfBlock = (entries, indent = 0) => {
  const inner = '\t'.repeat(indent + 1);

  const lines = Object.entries(entries).map(([key, value]) => {
    if (Array.isArray(value)) {
      // VDF allows a key to repeat (e.g. several FileExclusion entries).
      return value.map((item) => `${inner}"${key}"\t"${item}"`).join('\n');
    }
    if (value !== null && typeof value === 'object') {
      return `${inner}"${key}"\n${inner}{\n${vdfBlock(value, indent + 1)}\n${inner}}`;
    }
    return `${inner}"${key}"\t"${value}"`;
  });

  return lines.join('\n');
};

const writeVdf = (filePath, root) => {
  const [key] = Object.keys(root);
  const content = `"${key}"\n{\n${vdfBlock(root[key], 0)}\n}\n`;
  fs.writeFileSync(filePath, content);
};

// -----------------------------------------------------------------------------

const writeDepotScript = (steamDir, depotId, contentRoot) => {
  const filePath = path.join(steamDir, `depot_${depotId}.vdf`);

  writeVdf(filePath, {
    DepotBuild: {
      DepotID: depotId,
      ContentRoot: contentRoot,
      FileMapping: {
        LocalPath: '*',
        DepotPath: '.',
        recursive: '1',
      },
      FileExclusion: ['*.pdb', 'steam_appid.txt'],
    },
  });

  return filePath;
};

const writeAppBuildScript = (steamDir, { appId, desc, contentRoot, setlive, depots }) => {
  const filePath = path.join(steamDir, `app_build_${appId}.vdf`);

  writeVdf(filePath, {
    appbuild: {
      appid: appId,
      desc,
      buildoutput: path.join(steamDir, 'output'),
      contentroot: contentRoot,
      setlive,
      depots,
    },
  });

  return filePath;
};

// -----------------------------------------------------------------------------
// What is uploaded is whatever sits in the export folder, which is NOT what
// `project.godot` says: a publish run after an export left on another env ships
// weeks-old bytes under a fresh build number. The version and env of those exact
// bytes are read back from the payload (see baked-bundle.js) — that reading, not
// the repo, is what gets confirmed and what names the build on Steamworks.

// `slots` maps a store-side name to a folder under the content root: a Steam
// depot id, an itch channel. Both stores upload folder by folder, so both are
// verified the same way.
const verifyContent = (contentRoot, slots, logger) => {
  const report = [];

  for (const [slot, folder] of Object.entries(slots)) {
    const slotPath = path.resolve(contentRoot, folder);

    if (!fs.existsSync(slotPath)) {
      logger.error(`${slot}: missing folder ${slotPath} — run "fox export" first`);
      return null;
    }

    const files = fs.readdirSync(slotPath).filter((f) => !f.startsWith('.'));
    if (files.length === 0) {
      logger.error(`${slot}: ${slotPath} is empty`);
      return null;
    }

    const { version, env } = readBakedBundle(slotPath, files);
    report.push({ slot, folder, files: files.length, version, env, exportedAt: newestMtime(slotPath, files) });
  }

  return report;
};

// -----------------------------------------------------------------------------
// The confirmation exists for one line: the version actually baked in the
// depots. It is the answer to "what am I about to put on that branch", and it
// is deliberately read from the payload rather than from the repo, because the
// two disagreeing is precisely the accident this guards against.

const UPLOAD = 'upload';
const EXPORT = 'export';
const EXIT = 'exit';

const distinct = (report, field) => [...new Set(report.map((slot) => slot[field]).filter(Boolean))];

const payloadVersion = (report) => {
  const versions = distinct(report, 'version');
  return versions.length === 1 ? versions[0] : null;
};

const payloadEnv = (report) => {
  const envs = distinct(report, 'env');
  return envs.length === 1 ? envs[0] : null;
};

// Folders that disagree are named by what they hold, not counted: "0.9.0
// (macos, windows), 0.12.1 (linux)" says which export to redo, where a bare
// "they disagree" sends the reader back to the lines above to work it out.
const groupByValue = (report, field) => {
  const slotsHolding = (value) =>
    report
      .filter((entry) => entry[field] === value)
      .map(({ folder }) => folder)
      .join(', ');

  return distinct(report, field)
    .map((value) => `${value} (${slotsHolding(value)})`)
    .join(', ');
};

const confirmPayload = async ({
  logger,
  title,
  details,
  contentRoot,
  env,
  target,
  projectVersion,
  version,
  report,
  assumeYes,
  uploadChosen,
}) => {
  // The env and the version are read back from the payload whenever the folders
  // carry them, so the chips name what is IN the folders rather than what was
  // asked for. When the folders do NOT agree, there is no single value to name:
  // saying so is the whole point, and falling back to the repo here is what
  // once printed "payload is 0.26.3 while project.godot is 0.26.3" over three
  // folders holding 0.9.0 and 0.12.1.
  const bakedEnv = payloadEnv(report);
  const bakedVersion = payloadVersion(report);

  const mixedEnvs = !bakedEnv && distinct(report, 'env').length > 1;
  const mixedVersions = !bakedVersion && distinct(report, 'version').length > 1;

  const shownEnv = bakedEnv ? envChip(bakedEnv) : mixedEnvs ? `mixed: ${groupByValue(report, 'env')}` : envChip(env);

  const shownVersion = mixedVersions
    ? `mixed: ${groupByValue(report, 'version')} (project.godot says ${projectVersion})`
    : bakedVersion
      ? `${bakedVersion}${bakedVersion === projectVersion ? '' : ` (project.godot says ${projectVersion})`}`
      : `unknown, nothing readable in the folders (project.godot says ${projectVersion})`;

  const shown = {
    ...details,
    contentRoot,
    env: shownEnv,
    version: shownVersion,
  };

  report.forEach(({ slot, folder, files, version: slotVersion, env: slotEnv, exportedAt }) => {
    shown[slot] =
      `${folder}/ — ${slotVersion || 'version unknown'} ${slotEnv ? `(${slotEnv})` : ''} — ` +
      `${files} files — exported ${formatStamp(exportedAt)}`;
  });

  logger.data(shown);

  // The store is half of the answer to "what am I about to publish": the same
  // version and env go to two different places, so the chip names the target.
  // The full breakdown stays in the box above; a choice line only needs to say
  // that there is no single env.
  const envLabel = bakedEnv ? envChip(bakedEnv) : mixedEnvs ? 'mixed envs' : envChip(env);
  const destination = `(${envLabel}) to ${title} on ${targetChip(target)}`;

  // When the payload matches the repo there is one sensible answer, so a plain
  // confirm is enough. When it does not, refusing is not the useful reply: the
  // useful reply is the export that would fix it, offered first and by default.
  // A folder whose bytes say nothing readable is not a mismatch: it has always
  // been confirmed against the repo, and only a DISAGREEMENT sends the run to
  // the harder question below.
  if (!mixedVersions && !mixedEnvs && (!bakedVersion || bakedVersion === projectVersion)) {
    // `--yes` answers THIS confirm and only this one: the payload matches the
    // repo and every folder agrees, so there is one sensible answer and a
    // scripted loop should not stop on it.
    if (assumeYes) {
      logger.log(`--yes: uploading ${version} ${destination}`);
      return UPLOAD;
    }

    // The export offered below reads "fox export now, then publish": picking it
    // already answered this question, so the repaired payload goes up unasked.
    if (uploadChosen) {
      logger.log(`uploading ${version} ${destination}`);
      return UPLOAD;
    }

    const { go } = await inquirer.prompt([
      { message: `upload ${version} ${destination}?`, name: 'go', type: 'confirm', default: true },
    ]);

    return go ? UPLOAD : EXIT;
  }

  // What is wrong is said in the words of what was READ: one stale payload and
  // three folders exported at different times are not the same accident, and
  // the line has to be enough on its own to know which one it is.
  const trouble = mixedVersions
    ? `the folders hold ${groupByValue(report, 'version')}, not one version to publish` +
      ` (project.godot says ${projectVersion})`
    : `payload is ${bakedVersion} while project.godot is ${projectVersion}`;

  logger.warn(trouble);

  if (mixedEnvs) {
    logger.warn(`and they were exported on different envs: ${groupByValue(report, 'env')}`);
  }

  // ⛔ `--yes` deliberately does NOT reach here. A payload that disagrees with the
  // repo is exactly the case where the right answer depends on what the person
  // meant, and uploading the wrong build to a store is not undoable.
  if (assumeYes) {
    logger.error('--yes refuses a mismatched payload: export first, or answer the prompt yourself');
    return EXIT;
  }

  // `version` is what the upload would be LABELLED with: the agreed payload
  // version, or the repo's when the folders carry none. Naming it on the choice
  // keeps "upload anyway" from reading as if it shipped that version.
  const anyway = mixedVersions
    ? `upload these folders as they are, labelled ${version} ${destination}`
    : `upload ${version} anyway ${destination}`;

  const { choice } = await inquirer.prompt([
    {
      message: mixedVersions ? 'folders disagree, what now?' : `payload is ${version}, what now?`,
      name: 'choice',
      type: 'select',
      choices: [
        {
          name: `fox export ${envChip(env)} on ${targetChip(target)} now, then publish ${projectVersion}`,
          value: EXPORT,
        },
        { name: anyway, value: UPLOAD },
        { name: 'exit', value: EXIT },
      ],
    },
  ]);

  return choice;
};

// -----------------------------------------------------------------------------

const runSteamcmd = (login, appBuildPath, depots) =>
  new Promise((resolve) => {
    steamLogger.log('Uploading to SteamPipe (steamcmd)...');

    const steamLog = createSteamcmdLog(steamLogger, depots);

    // stdin stays inherited: steamcmd may still ask for a Steam Guard code, and
    // that prompt has to reach the real terminal.
    const steamcmd = spawn('steamcmd', ['+login', login, '+run_app_build', appBuildPath, '+quit'], {
      stdio: ['inherit', 'pipe', 'pipe'],
    });

    steamcmd.stdout.on('data', (chunk) => steamLog.push(chunk.toString()));
    steamcmd.stderr.on('data', (chunk) => steamLog.push(chunk.toString()));

    steamcmd.on('close', (code) => {
      steamLog.flush();

      if (code !== 0) {
        steamLogger.error(`steamcmd exited with code ${code}`);
        resolve(false);
        return;
      }
      resolve(true);
    });
  });

// -----------------------------------------------------------------------------
// `fox publish` alone asks what it is about to publish instead of relying on
// arguments typed from memory. The last answers are remembered under _build,
// which is gitignored: this is a convenience for one machine, never a shared
// setting — fox.config.json stays the source of truth for what a target IS.

const STATE_FILE = path.join(STEAM_DIR, 'last-publish.json');

const NO_BRANCH = '';
const OTHER_BRANCH = '\u0000other';

const readState = () => {
  try {
    return JSON.parse(fs.readFileSync(path.resolve(process.cwd(), STATE_FILE), 'utf8'));
  } catch {
    return {};
  }
};

const writeState = (state) => {
  const filePath = path.resolve(process.cwd(), STATE_FILE);
  shell.mkdir('-p', path.dirname(filePath));
  fs.writeFileSync(filePath, `${JSON.stringify(state, null, 2)}\n`);
};

const inquireTarget = async (settings, lastTarget) => {
  const targets = publishableTargets(settings);

  if (targets.length < 2) {
    return targets[0] || null;
  }

  const ordered = [
    ...targets.filter((target) => target === lastTarget),
    ...targets.filter((target) => target !== lastTarget),
  ];

  const { target } = await inquirer.prompt([
    {
      message: 'store',
      name: 'target',
      type: 'select',
      choices: ordered.map((value) => ({
        name: `${targetChip(value)} ${colorless(publishableEnvs(settings, value).join(', '))}`,
        value,
      })),
    },
  ]);

  return target;
};

const colorless = (text) => `(${text})`;

const inquireEnv = async (settings, target, lastEnv) => {
  const envs = publishableEnvs(settings, target);

  if (envs.length < 2) {
    return envs[0] || null;
  }

  const ordered = [...envs.filter((env) => env === lastEnv), ...envs.filter((env) => env !== lastEnv)];

  const { env } = await inquirer.prompt([
    {
      message: 'env',
      name: 'env',
      type: 'select',
      choices: ordered.map((value) => {
        const { appId } = readPublishConfig(settings, target, value);
        return { name: `${envChip(value)}${appId ? ` (appId ${appId})` : ''}`, value };
      }),
    },
  ]);

  return env;
};

// -----------------------------------------------------------------------------
// The branches offered are the ones that EXIST on Steamworks, read from the app
// itself: a name typed from memory, or remembered from a run that never
// committed, is accepted by steamcmd and then fails at the very end with
// "Failed to commit build", long after the bytes went up. `GetAppBetas` needs a
// PUBLISHER Web API key (Steamworks › Users & Permissions › Manage Groups ›
// Create Web API Key), in `STEAM_WEB_API_KEY`. Without it the list simply falls
// back to what is remembered and configured: reading branches is a convenience,
// never a requirement to publish.

const BETAS_URL = 'https://partner.steam-api.com/ISteamApps/GetAppBetas/v1/';

// `public` IS the default branch, and setting a build live on it from a CLI is
// the one irreversible move here: it ships to every player at once. It is left
// out on purpose — the "(none)" answer plus Steamworks is how that is done.
const DEFAULT_BRANCHES = new Set(['public', 'default']);

const fetchBranches = async (appId) => {
  const key = process.env.STEAM_WEB_API_KEY?.trim();

  if (!key || !appId || isPlaceholder(appId)) {
    return null;
  }

  try {
    const url = `${BETAS_URL}?key=${encodeURIComponent(key)}&appid=${encodeURIComponent(appId)}`;
    const response = await fetch(url);

    if (!response.ok) {
      return null;
    }

    const betas = (await response.json())?.response?.betas;

    if (!betas) {
      return null;
    }

    return Object.entries(betas)
      .filter(([name]) => !DEFAULT_BRANCHES.has(name))
      .map(([name, { Description }]) => ({ name, description: Description }));
  } catch {
    return null;
  }
};

const inquireBranch = async (steam, lastBranch) => {
  const live = await fetchBranches(steam.appId);

  if (!live) {
    steamLogger.warn('could not read the branches of this app (STEAM_WEB_API_KEY?): listing what is remembered');
  }

  // A remembered or configured branch that Steamworks does not know is dropped
  // rather than offered: proposing it again is how the same failed publish is
  // repeated.
  const names = live ? live.map(({ name }) => name) : [lastBranch, steam.branch].filter(Boolean);

  const ordered = [...new Set([...names.filter((name) => name === lastBranch), ...names])];

  const describe = (name) => {
    const description = live?.find((beta) => beta.name === name)?.description;
    return description ? `${name} (${description})` : name;
  };

  const { branch } = await inquirer.prompt([
    {
      message: 'branch',
      name: 'branch',
      type: 'select',
      choices: [
        ...ordered.map((value) => ({ name: describe(value), value })),
        {
          name: '(none: build stays unassigned, you must apply on default branch on steamworks)',
          value: NO_BRANCH,
        },
        { name: 'other...', value: OTHER_BRANCH },
      ],
    },
  ]);

  if (branch !== OTHER_BRANCH) {
    return branch;
  }

  const { typed } = await inquirer.prompt([{ message: 'branch name', name: 'typed', type: 'input' }]);

  return typed.trim();
};

// -----------------------------------------------------------------------------

const isPlaceholder = (value) => typeof value === 'string' && value.startsWith('<');

// -----------------------------------------------------------------------------
// The payload gate, shared by every store: read back what actually sits in the
// export folder, show it, and let the answer be the export that would fix it.
// Returns the version to publish, or null when nothing should be uploaded.

// `prepare` is what turns exported files into depot content (on Steam: the
// macOS .app unfolded out of its archive). It runs before EVERY reading, not
// once: an export inside the loop lays a fresh archive next to the bundle that
// the previous run unfolded, and reading the folder without repeating the step
// reports the OLD bundle — a payload that never agrees, one version bump per
// attempt, and a loop with no way out.
const settleOnPayload = async ({
  settings,
  logger,
  title,
  env,
  target,
  contentRoot,
  folders,
  details,
  prepare,
  assumeYes,
}) => {
  const projectVersion = readProjectVersion();

  const readFolders = () => (prepare && !prepare() ? null : verifyContent(contentRoot, folders, logger));

  let report = readFolders();

  if (!report) {
    return null;
  }

  let version = payloadVersion(report) || projectVersion;
  let uploadChosen = false;

  for (;;) {
    const decision = await confirmPayload({
      logger,
      title,
      details,
      contentRoot,
      env,
      target,
      projectVersion,
      version,
      report,
      assumeYes,
      uploadChosen,
    });

    if (decision !== EXPORT) {
      return decision === UPLOAD ? version : null;
    }

    uploadChosen = true;

    logger.log(`Running fox export on "${env}" for "${target}"...`);

    // `keepVersion`: this export repairs the payload of the version already
    // named in the offer above. Bumping would tag a commit per attempt and hand
    // back a payload that disagrees with the repo all over again.
    // `forcedPlatform: ALL`: a store receives every platform of its pair, so a
    // partial export would upload a payload missing the others.
    if (
      !(await exportBundle(settings, { forcedEnv: env, forcedTarget: target, forcedPlatform: ALL, keepVersion: true }))
    ) {
      logger.error('Export failed — nothing uploaded');
      return null;
    }

    report = readFolders();

    if (!report) {
      return null;
    }

    version = payloadVersion(report) || projectVersion;
  }
};

// -----------------------------------------------------------------------------
// itch.io — butler pushes one folder per channel, and a channel name carrying
// "windows" / "linux" / "osx" is what tells itch which platform it is.

const runButler = (folder, itchTarget, version) =>
  new Promise((resolve) => {
    itchLogger.log(`butler push ${folder} -> ${itchTarget}`);

    const butler = spawn('butler', ['push', folder, itchTarget, '--userversion', version], {
      stdio: ['inherit', 'inherit', 'inherit'],
    });

    butler.on('close', (code) => resolve(code === 0));
  });

const publishToItch = async (settings, { env, store, assumeYes }) => {
  const { core } = settings;
  const { user, game, channels } = store;

  if (!user || !game || !channels) {
    itchLogger.error('publish.itch requires user, game, and envs.<env>.channels');
    return;
  }

  if (isPlaceholder(user) || isPlaceholder(game)) {
    itchLogger.error(`Set your itch.io user and game in fox.config.json (got "${user}/${game}")`);
    return;
  }

  const contentRoot = path.resolve(process.cwd(), store.contentRoot || exportRoot(env, 'itch'));

  itchLogger.log(`Publishing ${core.title} to ${user}/${game}`);

  const details = {
    page: `https://${user}.itch.io/${game}`,
    env: envChip(env),
  };

  const version = await settleOnPayload({
    settings,
    logger: itchLogger,
    title: core.title,
    env,
    target: 'itch',
    contentRoot,
    folders: channels,
    details,
    assumeYes,
  });

  if (!version) {
    itchLogger.done('Nothing uploaded');
    return;
  }

  if (!shell.which('butler')) {
    itchLogger.error('butler not found — install it: https://itch.io/docs/butler/installing.html');
    return;
  }

  for (const [channel, folder] of Object.entries(channels)) {
    const ok = await runButler(path.resolve(contentRoot, folder), `${user}/${game}:${channel}`, version);

    if (!ok) {
      itchLogger.error(`butler failed on channel "${channel}" — later channels not pushed`);
      return;
    }
  }

  itchLogger.done(`Pushed ${version} to https://${user}.itch.io/${game}`);
};

// -----------------------------------------------------------------------------

const publish = async (settings, params) => {
  const { config } = settings;

  const state = readState();

  // Arguments still win, so a scripted run never stops on a prompt; only what is
  // missing is asked for. A first argument naming an env rather than a store is
  // read as one — `fox publish demo staging` predates the target axis and still
  // means the demo on Steam.
  // `--yes` is stripped before the positional reading, so it can sit anywhere on
  // the line without being mistaken for a store or an env.
  const assumeYes = params.includes('--yes');
  params = params.filter((param) => param !== '--yes');

  const knownTargets = publishableTargets({ publish: config });
  const argTarget = knownTargets.includes(params[0]) ? params[0] : null;
  const rest = argTarget ? params.slice(1) : params;

  const target = argTarget || (await inquireTarget({ publish: config }, state.target));

  if (!target) {
    foxLogger.error('Nothing to publish: fox.config.json declares no "publish.<store>"');
    return;
  }

  const knownEnvs = publishableEnvs({ publish: config }, target);
  const argEnv = knownEnvs.includes(rest[0]) ? rest[0] : null;
  const argBranch = argEnv ? rest[1] : rest[0];

  const env = argEnv || (await inquireEnv({ publish: config }, target, state.envs?.[target]));

  if (!env) {
    foxLogger.error(`publish.${target} declares no envs in fox.config.json`);
    return;
  }

  const store = readPublishConfig({ publish: config }, target, env);

  writeState({
    ...state,
    target,
    envs: { ...(state.envs || {}), [target]: env },
  });

  if (target === 'itch') {
    return publishToItch(settings, { env, store, assumeYes });
  }

  return publishToSteam(settings, { env, store, argBranch, state, assumeYes });
};

// -----------------------------------------------------------------------------

const publishToSteam = async (settings, { env, store, argBranch, state, assumeYes }) => {
  const { core } = settings;

  const remembered = state.branches?.[env];

  const branch =
    argBranch !== undefined && argBranch !== null
      ? argBranch
      : await inquireBranch(store, remembered === undefined ? store.branch : remembered);

  writeState({ ...readState(), branches: { ...(state.branches || {}), [env]: branch } });

  const { appId, login, depots } = store;

  if (!appId || !login || !depots) {
    steamLogger.error(`publish.steam.envs.${env} requires appId, login and depots`);
    return;
  }

  if (isPlaceholder(login)) {
    steamLogger.error(`Set your Steam partner login in fox.config.json (got placeholder "${login}")`);
    return;
  }

  if (isPlaceholder(appId)) {
    steamLogger.error(
      `Create the app in Steamworks, then set publish.steam.envs.${env}.appId/depots in fox.config.json (got placeholder "${appId}")`,
    );
    return;
  }

  // ---------

  const absoluteContentRoot = path.resolve(process.cwd(), store.contentRoot || exportRoot(env, 'steam'));

  steamLogger.log(`Publishing ${core.title} (appId ${appId})`);

  const version = await settleOnPayload({
    settings,
    logger: steamLogger,
    title: core.title,
    env,
    target: 'steam',
    contentRoot: absoluteContentRoot,
    folders: depots,
    details: {
      app: `${core.title} (appId ${appId})`,
      login,
      branch: branch || '(none: build stays unassigned, you must apply on default branch on steamworks)',
      env: envChip(env),
    },
    prepare: () => unfoldBundles(absoluteContentRoot, depots, steamLogger),
    assumeYes,
  });

  if (!version) {
    steamLogger.done('Nothing uploaded');
    return;
  }

  // ---------

  const steamDir = path.resolve(process.cwd(), STEAM_DIR);
  shell.mkdir('-p', path.join(steamDir, 'output'));

  const depotScripts = {};
  for (const [depotId, folder] of Object.entries(depots)) {
    writeDepotScript(steamDir, depotId, path.resolve(absoluteContentRoot, folder));
    depotScripts[depotId] = `depot_${depotId}.vdf`;
  }

  const envSuffix = env === 'release' ? '' : ` (${env})`;
  const appBuildPath = writeAppBuildScript(steamDir, {
    appId,
    desc: `${core.title} ${version}${envSuffix}${branch ? ` (${branch})` : ''}`,
    contentRoot: absoluteContentRoot,
    setlive: branch,
    depots: depotScripts,
  });

  steamLogger.success(`Generated VDF scripts in ${STEAM_DIR}/`);

  // ---------

  if (!shell.which('steamcmd')) {
    steamLogger.error('steamcmd not found — install it: https://developer.valvesoftware.com/wiki/SteamCMD');
    return;
  }

  const ok = await runSteamcmd(login, appBuildPath, depots);
  if (!ok) {
    steamLogger.error('Publish failed');
    return;
  }

  if (branch) {
    steamLogger.done(`Build uploaded and set live on branch "${branch}"`);
  } else {
    steamLogger.done(
      `Build uploaded — assign it to a branch in Steamworks › SteamPipe › Builds: https://partner.steamgames.com/apps/builds/${appId}`,
    );
  }

  return true;
};

// -----------------------------------------------------------------------------

export default publish;
