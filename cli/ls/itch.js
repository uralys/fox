// -----------------------------------------------------------------------------
// `fox ls:itch` answers the itch half of the same question: is the build live on
// the page the one sitting in my export folder?
//
// The confrontation is on the VERSION, not on a hash: butler stores a build as a
// diff against its parent and never exposes the bytes it reassembled, so there is
// no equivalent of the Deck's PCK sha here. What it does expose is the
// `userVersion` `fox publish` stamped on the push — which is itself read from the
// payload — so comparing it against the version baked in the local folder still
// says whether the page carries these exact bytes' release.
//
// itch is optional by design: no butler, or a butler that cannot reach the API,
// simply means the local half is reported on its own. It is a listing, never a
// gate.

import { execFile } from 'node:child_process';
import path from 'node:path';
import shell from 'shelljs';

// -----------------------------------------------------------------------------

import { formatStamp } from '../bundler/baked-bundle.js';
import { envChip } from '../bundler/export.js';
import { exportRoot, publishableEnvs, readPublishConfig } from '../bundler/publish-config.js';
import { createLogger, foxLogger, link, withSpinner } from '../logger.js';
import { alignRows, ko, ok, pending, printExport, readLocalSlots, warnOnLocalVersions } from './local.js';

// -----------------------------------------------------------------------------

const itchLogger = createLogger({ name: 'itch', color: 'purple' });

const COMPLETED = 'completed';

const pageUrl = (page) => {
  const [user, game] = page.split('/');
  return `https://${user}.itch.io/${game}`;
};

// -----------------------------------------------------------------------------
// `butler status` prints one JSON object per line and only the last one is the
// result; the others are progress and log records that a plain JSON.parse of the
// whole output would choke on.

const parseButler = (stdout) => {
  const result = stdout
    .split('\n')
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter((record) => record && record.type === 'result' && record.value)
    .pop();

  if (!result || !Array.isArray(result.value.channels)) {
    return null;
  }

  const channels = {};

  result.value.channels.forEach(({ name, head, uploadId }) => {
    channels[name] = {
      uploadId,
      buildId: head?.id,
      state: head?.state,
      version: head?.userVersion,
      updatedAt: head?.updatedAt ? new Date(head.updatedAt) : null,
    };
  });

  return channels;
};

const readItch = (page) =>
  new Promise((resolve) => {
    if (!shell.which('butler')) {
      resolve({ reachable: false, reason: 'butler not found — https://itch.io/docs/butler/installing.html' });
      return;
    }

    execFile('butler', ['status', page, '--json'], { maxBuffer: 1024 * 1024 }, (error, stdout) => {
      if (error) {
        resolve({ reachable: false, reason: (error.message || '').trim().split('\n').pop() });
        return;
      }

      const channels = parseButler(stdout);

      if (!channels) {
        resolve({ reachable: false, reason: `butler returned no channel for ${page}` });
        return;
      }

      resolve({ reachable: true, channels });
    });
  });

// -----------------------------------------------------------------------------

// One channel against its export folder, on the version `fox publish` stamped.
const channelStatus = (remote, channel) => {
  if (!remote) {
    return { matches: false, cell: ko('never pushed') };
  }

  if (remote.state !== COMPLETED) {
    return { matches: false, cell: pending(remote.state || 'state unknown') };
  }

  if (!channel?.version) {
    return { matches: !channel, cell: channel ? remote.version || 'version unknown' : 'not in fox.config.json' };
  }

  if (remote.version !== channel.version) {
    return { matches: false, cell: ko(`${remote.version || '?'}, ${channel.folder}/ holds ${channel.version}`) };
  }

  return { matches: true, cell: ok(remote.version) };
};

// -----------------------------------------------------------------------------

const reportTarget = ({ label, page, contentRoot, channels, itch, projectVersion }) => {
  const local = readLocalSlots(path.resolve(process.cwd(), contentRoot), channels);

  itchLogger.reset();
  itchLogger.log(`${envChip(label)} ${page} · ${contentRoot}/`);

  printExport(itchLogger, local);
  warnOnLocalVersions(itchLogger, local, projectVersion, label);

  if (!itch?.reachable) {
    return;
  }

  // A channel declared nowhere locally still lives on the page, and it is the
  // one an old push leaves behind: worth a row, never a failure.
  const undeclared = Object.keys(itch.channels).filter((name) => !local.some(({ slot }) => slot === name));

  const rows = [
    ...local.map((channel) => ({ name: channel.slot, channel })),
    ...undeclared.map((name) => ({ name, channel: null })),
  ].map(({ name, channel }) => {
    const remote = itch.channels[name];
    const status = channelStatus(remote, channel);

    return {
      ...status,
      declared: Boolean(channel),
      cells: [
        `  ${name}`,
        remote ? `#${remote.buildId}` : '',
        remote?.updatedAt ? formatStamp(remote.updatedAt) : '',
        status.cell,
      ],
    };
  });

  alignRows([['  channel', 'build', 'pushed', ''], ...rows.map(({ cells }) => cells)]).forEach((line) => {
    itchLogger.row(line);
  });

  const declared = rows.filter((row) => row.declared);
  const behind = declared.filter((row) => !row.matches).length;

  if (!behind && declared.length) {
    itchLogger.done(`players have ${link(local[0].version, pageUrl(page))}`);
    return;
  }

  itchLogger.warn(`${behind}/${declared.length} channels do not serve the export`);
};

// -----------------------------------------------------------------------------
const lsItch = async (settings, { projectVersion }) => {
  const { publish } = settings;

  const targets = publishableEnvs({ publish }, 'itch')
    .map((env) => ({ label: env, itch: readPublishConfig({ publish }, 'itch', env), env }))
    .filter(({ itch }) => itch?.user && itch.game && !String(itch.user).startsWith('<'));

  if (!targets.length) {
    foxLogger.error('No itch.io game configured — add "publish.itch.envs" to fox.config.json');
    return false;
  }

  // One page per (user, game) pair, so one butler call per page even when several
  // envs push their own channels to it.
  const pages = [...new Set(targets.map(({ itch }) => `${itch.user}/${itch.game}`))];
  const statuses = {};

  for (const page of pages) {
    statuses[page] = await withSpinner(`reading ${page} on itch.io`, readItch(page));

    if (!statuses[page].reachable) {
      // Not an error: the listing is still worth printing without it.
      itchLogger.log(`${page} not read — local builds only (${statuses[page].reason})`);
    }
  }

  targets.forEach(({ label, itch, env }) => {
    const page = `${itch.user}/${itch.game}`;

    reportTarget({
      label,
      page,
      contentRoot: itch.contentRoot || exportRoot(env, 'itch'),
      channels: itch.channels,
      itch: statuses[page],
      projectVersion,
    });
  });

  return true;
};

export default lsItch;
