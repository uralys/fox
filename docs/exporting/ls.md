# 📋 listing builds: is what ships what I exported?

`fox ls` answers one question, store by store: **is the build that ships the one sitting in my export folder?**

Neither half can answer it alone. The store knows a build number and a channel, but nothing about what those bytes contain; the export folder knows a version, but not whether the store ever shipped it. So both sides are read and confronted.

```sh
fox ls          # every store declared under publish
fox ls:steam    # the Steam half only
fox ls:itch     # the itch.io half only
```

Every env declared under `publish.<store>.envs` in `fox.config.json` is listed, so a project shipping a demo next to the game gets both.

## ls:steam: against Steamworks and the Steam Deck

One block per app. `steamcmd app_info_print` gives **every branch** of the app, not only the one `fox.config.json` names: a build set live by hand on Steamworks (`public`, `internal`…) shows up like the others. Each branch is joined to the last upload made from this machine on the **manifest**, depot by depot, the only identifier that proves identical bytes.

```txt
● Steam PROD app 4758990 · export/release/steam/
│  export   1.4.3 PROD · windows linux macos · 2026-12-04 16:54
│  upload   build 27148048 · 2026-12-04 16:54
│    branch     build      set live
│    public     27148048   2026-12-04 16:58   ✓ last upload 3/3
│    internal   27148048   2026-12-04 16:54   ✓ last upload 3/3
└─ ✓  players have 1.4.3
```

- `export` takes one row when the depot folders agree, one row per folder otherwise.
- A branch on another build reads `✗ older build than the last upload` (or `newer`). A branch on the uploaded build with a depot that differs reads `✗ last upload 2/3`, followed by the depot that differs.
- The closing line is about `public` alone, the only branch a player receives: `players have 1.4.3`, `players are on build …, not the last upload`, or `branch "public" has never been set live`.
- When the Deck answers, a `deck` row says which build and branch it mounted, and whether its PCK is the local `linux` one (the PCK is identical across platforms, unlike the executable). The same row flags a pending update and a requested branch that differs from the mounted one (Steam needs a restart).

It also warns when the depots disagree on the version, when the export is behind `project.godot`, and when the export is newer than the last upload (not published yet).

The Deck is optional: it is a listing, never a gate. An unreachable Deck prints one info line and the local half is reported on its own.

```txt
●  SteamDeck deck@steamdeck.local not connected — local builds only (…)
```

The host defaults to `deck@steamdeck.local` over `ssh` in batch mode. Override it per project:

```json
{
  "ls": {
    "host": "deck@steamdeck.local",
    "timeout": 8
  }
}
```

## ls:itch — against the itch.io page

`butler status --json` gives, for each channel, the build that is live on the page.

```txt
● itch DEMO uralys/faraday-corridors · export/demo/itch/
│  export   1.4.3 DEMO · windows linux macos web · 2026-12-04 16:15
│    channel        build      pushed
│    windows-demo   #2593917   2026-12-04 16:15   ✓ 1.4.3
│    html5-demo     #2593922   2026-12-04 16:15   ✓ 1.4.3
└─ ✓  players have 1.4.3
```

Here the confrontation is on the **version**, not on a hash: butler stores a build as a diff against its parent and never exposes the bytes it reassembled, so there is no equivalent of the Deck's PCK sha. What it does expose is the `userVersion` `fox publish` stamped on the push — itself read from the payload — so it still says whether the page carries these exact bytes' release.

A channel row reads `✗ never pushed`, `⚠ processing` (or `failed`), or `✗ 1.4.2, windows/ holds 1.4.3` when the page serves another version than the folder.

A channel live on the page but no longer declared in `fox.config.json` gets a row too, as information: an old push leaves one behind, and nothing here removes it.

itch is optional the same way. No `butler`, or a `butler` that cannot reach the API, prints one info line and the local half is reported on its own.

```txt
●  itch uralys/faraday-corridors not read — local builds only (butler not found — …)
```
