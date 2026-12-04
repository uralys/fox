// -----------------------------------------------------------------------------
// `fox ls:steam` answers one question: are the bytes in my export folder the
// ones Steam serves — and the ones the Deck runs?
//
// No half can answer it alone. Steam knows a BuildID and a manifest but nothing
// about what those bytes contain; the export folder knows a version but not
// whether Steam ever shipped it; the Deck knows what it downloaded but not what
// the branch points at now. So three sides are read and joined on the only
// identifier each pair shares: the MANIFEST between the store and the last
// upload, the PCK sha between the Deck and the export folder.
//
// Store and Deck are both optional by design: unreachable simply means the local
// half is reported on its own. It is a listing, never a gate.

import { execFile } from 'node:child_process';
import path from 'node:path';

// -----------------------------------------------------------------------------

import { formatStamp } from '../bundler/baked-bundle.js';
import { envChip } from '../bundler/export.js';
import { exportRoot, publishableEnvs, readPublishConfig } from '../bundler/publish-config.js';
import { createLogger, foxLogger, link, withSpinner } from '../logger.js';
import {
  alignRows,
  ko,
  localVersions,
  ok,
  pending,
  printExport,
  readLocalSlots,
  SHORT_SHA,
  warnOnLocalVersions,
} from './local.js';
import { DEFAULT_BRANCH, readLastUpload, readSteamStore, storeBranches, storeSlot } from './steam-store.js';

// -----------------------------------------------------------------------------

const deckLogger = createLogger({ name: 'SteamDeck', color: 'magenta' });
const steamLogger = createLogger({ name: 'Steam', color: 'magenta' });

const DEFAULT_HOST = 'deck@steamdeck.local';

// A demo has no store page of its own: Steam redirects its app id to the page
// of the game it belongs to, where the demo is a button.
const storeUrl = (appId) => `https://store.steampowered.com/app/${appId}`;
const DEFAULT_TIMEOUT = 8;

// The Deck depot: the only platform folder a Linux handheld can be compared to.
const DECK_PLATFORM = 'linux';

// -----------------------------------------------------------------------------
// Remote reading, in shell, because the payload stays on the Deck: pulling a
// 40MB PCK over SSH on every listing to reuse the JS reader would cost seconds
// for a value a grep answers in place. It mirrors `readBakedValue` on the one
// key it needs — the `[^[:print:]]` guard after the key is what keeps
// `bundle/versionCode` from being read as `bundle/version`.

const remoteScript = (appIds) => `
STEAM="$HOME/.local/share/Steam/steamapps"

for APPID in ${appIds.join(' ')}; do
  echo "app $APPID"
  ACF="$STEAM/appmanifest_$APPID.acf"

  if [ ! -f "$ACF" ]; then
    echo "installed no"
    continue
  fi

  echo "installed yes"

  field() {
    sed -n "s/.*\\"$1\\"[[:space:]]*\\"\\([^\\"]*\\)\\".*/\\1/p" "$ACF"
  }

  echo "buildid $(field buildid | head -1)"
  echo "targetBuildId $(field TargetBuildID | head -1)"
  echo "stateFlags $(field StateFlags | head -1)"
  echo "lastUpdated $(field LastUpdated | head -1)"

  # "BetaKey" appears twice: UserConfig (the branch asked for) then
  # MountedConfig (the branch actually mounted). They can disagree.
  echo "wantedBranch $(field BetaKey | head -1)"
  echo "mountedBranch $(field BetaKey | tail -1)"

  GAME="$STEAM/common/$(field installdir | head -1)"
  PCK=$(ls "$GAME"/*.pck 2>/dev/null | head -1)

  if [ -z "$PCK" ]; then
    echo "pck none"
    continue
  fi

  echo "pck $(basename "$PCK")"
  echo "sha $(sha256sum "$PCK" | cut -d' ' -f1)"
  echo "version $(LC_ALL=C grep -aoE 'bundle/version[^[:print:]]+[[:print:]]+' "$PCK" | head -1 | sed 's|bundle/version||' | tr -cd '[:print:]')"
  echo "env $(LC_ALL=C grep -aoE 'bundle/env[^[:print:]]+[[:print:]]+' "$PCK" | head -1 | sed 's|bundle/env||' | tr -cd '[:print:]')"
done
`;

const parseRemote = (stdout) => {
  const apps = {};
  let current = null;

  stdout.split('\n').forEach((line) => {
    const [key, ...rest] = line.trim().split(' ');
    const value = rest.join(' ').trim();

    if (!key) {
      return;
    }

    if (key === 'app') {
      current = { appId: value };
      apps[value] = current;
      return;
    }

    if (current) {
      current[key] = value;
    }
  });

  return apps;
};

const readDeck = (host, timeout, appIds) =>
  new Promise((resolve) => {
    execFile(
      'ssh',
      ['-o', 'BatchMode=yes', '-o', `ConnectTimeout=${timeout}`, host, remoteScript(appIds)],
      { maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          resolve({ reachable: false, reason: (error.message || '').trim().split('\n').pop() });
          return;
        }

        resolve({ reachable: true, apps: parseRemote(stdout) });
      },
    );
  });

// -----------------------------------------------------------------------------
// StateFlags is a bitfield; 4 alone means "fully installed, nothing pending".
// Anything else is worth showing raw rather than interpreted, because the
// interesting cases (update required, update running) are exactly the ones a
// wrong guess would hide.

const FULLY_INSTALLED = '4';

// What the Deck runs, joined to the local linux payload on the PCK sha.
const deckLine = (installed, local, contentRoot) => {
  if (installed?.installed !== 'yes') {
    return 'not installed';
  }

  const branch = installed.mountedBranch || 'default';
  const chip = installed.env ? ` ${envChip(installed.env)}` : '';
  const parts = [`build ${installed.buildid || '?'} on "${branch}" · ${installed.version || 'version unknown'}${chip}`];

  const reference = local.find(({ folder }) => folder === DECK_PLATFORM);

  if (reference?.sha && installed.sha) {
    parts.push(
      reference.sha === installed.sha
        ? ok(`runs ${contentRoot}/${DECK_PLATFORM}`)
        : ko(
            `PCK ${installed.sha.slice(0, SHORT_SHA)} is not ${contentRoot}/${DECK_PLATFORM} (${reference.sha.slice(0, SHORT_SHA)})`,
          ),
    );
  }

  if (installed.targetBuildId && installed.targetBuildId !== installed.buildid) {
    parts.push(pending(`update pending to ${installed.targetBuildId}`));
  }

  if (installed.wantedBranch !== installed.mountedBranch) {
    parts.push(pending(`"${installed.wantedBranch || 'default'}" requested, restart Steam`));
  }

  if (installed.stateFlags && installed.stateFlags !== FULLY_INSTALLED) {
    parts.push(`stateFlags ${installed.stateFlags}`);
  }

  return parts.join(' · ');
};

// -----------------------------------------------------------------------------
// The upload this machine last made, kept only when it came from this export:
// the depot logs are overwritten by every publish, whatever the env.

const lastUpload = (appId, depots, contentRoot) => {
  const upload = readLastUpload(appId, Object.keys(depots));
  const absoluteContentRoot = path.resolve(process.cwd(), contentRoot);
  const foreign = Object.values(upload.depots).find(
    ({ contentPath }) => contentPath && !contentPath.startsWith(absoluteContentRoot),
  );
  const recorded = Object.values(upload.depots).some(({ manifest }) => manifest);

  return { ...upload, foreign: foreign?.contentPath, usable: recorded && !foreign };
};

const uploadLine = (upload) => {
  if (upload.foreign) {
    return `upload   last one came from ${upload.foreign}, not from this export`;
  }

  if (!upload.usable) {
    return 'upload   no record on this machine';
  }

  const at = upload.uploadedAt ? ` · ${formatStamp(upload.uploadedAt)}` : '';
  return `upload   build ${upload.buildId || '?'}${at}`;
};

// -----------------------------------------------------------------------------
// One branch against the last upload, joined depot by depot on the MANIFEST,
// the only identifier that proves identical bytes. The per-depot detail is
// only returned when the branch is on the uploaded build yet some depot
// differs: a branch on another build differs everywhere, saying so once is
// enough.

const branchVerdict = (app, branch, depots, upload) => {
  const depotIds = Object.keys(depots);
  const slots = depotIds.map((depotId) => storeSlot(app, branch, depotId));
  const head = slots.find((slot) => slot?.buildId) || slots.find(Boolean) || storeSlot(app, branch, '');

  const row = [branch, head?.buildId || '?', head?.updatedAt ? formatStamp(head.updatedAt) : '?'];

  if (!upload.usable) {
    return { head, matches: false, cells: [...row, ''], details: [] };
  }

  const matched = depotIds.filter(
    (depotId, index) => slots[index]?.manifest && slots[index].manifest === upload.depots[depotId]?.manifest,
  );

  if (matched.length === depotIds.length) {
    return {
      head,
      matches: true,
      cells: [...row, ok(`last upload ${matched.length}/${depotIds.length}`)],
      details: [],
    };
  }

  if (head?.buildId && upload.buildId && head.buildId !== upload.buildId) {
    const age = Number(head.buildId) < Number(upload.buildId) ? 'older' : 'newer';
    return { head, matches: false, cells: [...row, ko(`${age} build than the last upload`)], details: [] };
  }

  const details = depotIds
    .map((depotId, index) => {
      if (matched.includes(depotId)) {
        return null;
      }

      const served = slots[index]?.manifest;
      const created = upload.depots[depotId]?.manifest;

      return served
        ? `${depots[depotId]}: serves manifest ${served}, the upload created ${created || '?'}`
        : `${depots[depotId]}: not served on this branch`;
    })
    .filter(Boolean);

  return {
    head,
    matches: false,
    cells: [...row, ko(`last upload ${matched.length}/${depotIds.length}`)],
    details,
  };
};

// -----------------------------------------------------------------------------
// The closing verdict is about the public branch alone: it is the only one a
// player receives, every other one needs a beta key.

const publicVerdict = (verdicts, version, appId) => {
  const player = verdicts.find(({ branch }) => branch === DEFAULT_BRANCH);

  if (!player?.head) {
    steamLogger.warn(`branch "${DEFAULT_BRANCH}" has never been set live: no player can see this app yet`);
    return;
  }

  if (player.matches) {
    steamLogger.done(`players have ${link(version || `build ${player.head.buildId}`, storeUrl(appId))}`);
    return;
  }

  steamLogger.warn(
    `players are on ${link(`build ${player.head.buildId || '?'}`, storeUrl(appId))}, not the last upload`,
  );
};

// -----------------------------------------------------------------------------

const reportTarget = ({ label, appId, contentRoot, depots, store, deck, projectVersion }) => {
  const local = readLocalSlots(path.resolve(process.cwd(), contentRoot), depots);
  const app = store?.reachable ? store.apps[appId] : null;
  const upload = lastUpload(appId, depots, contentRoot);

  steamLogger.reset();
  steamLogger.log(`${envChip(label)} app ${appId} · ${contentRoot}/`);

  printExport(steamLogger, local);
  warnOnLocalVersions(steamLogger, local, projectVersion, label);

  if (app || upload.usable || upload.foreign) {
    steamLogger.row(uploadLine(upload));
  }

  const exportedAt = Math.max(...local.map(({ exportedAt }) => exportedAt?.getTime() || 0));

  if (upload.usable && upload.uploadedAt && exportedAt > upload.uploadedAt.getTime()) {
    steamLogger.warn('the export is newer than the last upload: it has not been published');
  }

  if (deck?.reachable) {
    steamLogger.row(`deck     ${deckLine(deck.apps[appId], local, contentRoot)}`);
  }

  if (!app) {
    return;
  }

  const verdicts = storeBranches(app).map((branch) => ({
    branch,
    ...branchVerdict(app, branch, depots, upload),
  }));

  alignRows([
    ['  branch', 'build', 'set live', ''],
    ...verdicts.map(({ cells: [name, ...rest] }) => [`  ${name}`, ...rest]),
  ]).forEach((line, index) => {
    steamLogger.row(line);

    const details = index ? verdicts[index - 1].details : [];
    for (const detail of details) {
      steamLogger.row(`      ${detail}`);
    }
  });

  const versions = localVersions(local);
  publicVerdict(verdicts, versions.length === 1 && upload.usable ? versions[0] : null, appId);
};

// -----------------------------------------------------------------------------
const lsSteam = async (settings, { projectVersion }) => {
  const { config, publish } = settings;

  // The deck only ever runs Steam builds, so this listing walks the Steam target's
  // envs — one entry per Steam app the project publishes.
  const targets = publishableEnvs({ publish }, 'steam')
    .map((env) => ({ label: env, steam: readPublishConfig({ publish }, 'steam', env), env }))
    .filter(({ steam }) => steam?.appId && !String(steam.appId).startsWith('<'));

  if (!targets.length) {
    foxLogger.error('No Steam app configured — add "publish.steam.envs" to fox.config.json');
    return false;
  }

  const host = config?.host || DEFAULT_HOST;
  const timeout = config?.timeout || DEFAULT_TIMEOUT;
  const appIds = targets.map(({ steam }) => steam.appId);

  // Both remote reads are independent and both are slow: the Deck waits on SSH,
  // steamcmd on a session and the appinfo cache.
  const [deck, store] = await withSpinner(
    `reading Steamworks and ${host}`,
    Promise.all([readDeck(host, timeout, appIds), readSteamStore(publish.steam?.login, appIds)]),
  );

  if (!store.reachable) {
    // Not an error: the listing is still worth printing without it.
    steamLogger.log(`Steamworks not read — local builds only (${store.reason})`);
  }

  if (!deck.reachable) {
    deckLogger.log(`${host} not connected — local builds only${deck.reason ? ` (${deck.reason})` : ''}`);
  }

  targets.forEach(({ label, steam, env }) => {
    reportTarget({
      label,
      appId: steam.appId,
      contentRoot: steam.contentRoot || exportRoot(env, 'steam'),
      depots: steam.depots,
      store,
      deck,
      projectVersion,
    });
  });

  return true;
};

export default lsSteam;
