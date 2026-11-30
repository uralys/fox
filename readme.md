# Fox

[![release](https://img.shields.io/github/v/release/uralys/fox)](https://github.com/uralys/fox/releases) [![License](https://img.shields.io/badge/License-MIT-green.svg?colorB=3cc712)](license)

🦊 Fox provides tooling while developing with Godot Engine.

**From the first scene to the store page**: a skeleton to hang your game on,
GDScript libs that spare you the boilerplate, and one CLI to run, export and
publish on Steam and itch.io.

<p align="center"><img title="fox" alt="Fox" width="420" src="./assets/logo.png"></p>

## The skeleton

A Fox game is a Godot project with one root scene, one router, and screens. Fox
brings the three of them, then gets out of the way.

```sh
your-game/
├── addons/fox/          # the runtime, pinned at the version you chose
├── fox.config.json      # bundles, exports, stores
├── project.godot
└── src/
    ├── app.tscn         # app > scene + hud
    ├── app.gd
    ├── router.gd
    └── screens/
        ├── home.tscn
        └── home.gd
```

`app.gd` boots the tree Fox expects, and opens your first screen:

```gdscript
extends 'res://addons/fox/core/app.gd'

func _ready():
  super._ready()
  Router.openHome()
```

`router.gd` names your screens once. From anywhere in the game, navigation is
then a single call, `Router.openHome({level = 3})`, with transitions, a loader
and the restored navigation state included:

```gdscript
extends 'res://addons/fox/core/router.gd'

var home = preload('res://src/screens/home.tscn')

func openHome(options = {}):
  openScene(home, options)
```

A screen extends `FoxScreen`: the router instantiates it, hands it what the
navigation passed, and it relays out on its own when the window is resized: the
Steam Deck ↔ desktop split costs nothing per screen.

```gdscript
extends FoxScreen

func onOpen(options):
  _layout()

func _onViewportResized():
  _layout()
```

Everything else is autoloads you call directly: `Animate` and `Motion` for
tweens and idle motion, `Sound`, `HTTP`, `Controls`, `Steam`, `Leaderboard`,
`Gesture`, and the `__` utility belt.

## The CLI

One command per step of a game's life, the same on macOS, Linux and Windows:

```sh
fox run:game                # run your game, hot reloading as you code
fox export                  # export a bundle for one of your presets
fox publish steam release   # upload it to the store
```

Version bumps, asset imports, icons, splashscreens and store screenshots have
their command too: see the [CLI reference](./docs/cli/getting-started.md).

## Installation

One command, run from your Godot project, on macOS, Linux and Windows (Git Bash
or WSL):

```sh
cd your-game
curl -fsSL https://raw.githubusercontent.com/uralys/fox/main/install.sh | sh
```

It installs both halves of Fox from the same release: the runtime, mounted at
`res://addons/fox` and committed with your game, and the global `fox`
executable. The CLI is optional, and needs NodeJS >= 26: without it the addon is
mounted all the same, since it needs nothing but Godot.

Then enable the plugin once from `Project > Project Settings > Plugins > Fox`:
it registers the `G`, `DEBUG` and `Gesture` autoloads, and leaves alone any
autoload your game already declares.

Your game is now pinned, and moves to the next Fox when you decide to:
`fox upgrade` swaps `addons/fox` for a released version, whole, and pins the
executable with it. Every other command tells you when there is one to take,
reading the latest release at most once every six hours: `fox` and `fox --help`
check on the spot, and print the notice under the command table.

The full walkthrough (prerequisites, main scene, optional autoloads) is in
[Installing Fox](./docs/install.md).

> Coming from Fox 1.x? The runtime moved from `res://fox/` to
> `res://addons/fox/`: see the [2.0.0 release notes](https://github.com/uralys/fox/releases/tag/v2.0.0)
> for the migration steps.

## Documentation

The full index lives in [docs](./docs/readme.md):

- [Core](./docs/readme.md#core): globals, router, screens & responsive, sound,
  files, Steam, leaderboard
- [Input](./docs/readme.md#input): controls, touch & drag, multitouch,
  draggable camera
- [Animation & UI](./docs/readme.md#animation--ui): `Animate`, `Motion`,
  popups, components
- [Libs & utilities](./docs/readme.md#libs--utilities): HTTP, `__`, frame
  probe, in-app purchases
- [CLI](./docs/readme.md#cli): install, commands, hot reload, versions
- [Exporting & shipping](./docs/readme.md#exporting--shipping): building,
  exporting, images, publishing, Android & iOS

## Games created with Fox

<a href="https://uralys.itch.io/dead-on-paper"><img alt="dead-on-paper" width="128" title="dead-on-paper" src="./assets/docs/games/dead-on-paper.png"></a>
<a href="https://uralys.itch.io/ld60"><img alt="seva" width="128" title="seva" src="./assets/docs/games/seva-robot.png"></a>
<a href="https://uralys.com/sylvestrine"><img alt="sylvestrine" width="128" title="sylvestrine" src="./assets/docs/games/sylvestrine.png"></a>
<a href="https://store.steampowered.com/app/4758990/Faraday_Corridors/?utm_source=github&utm_medium=readme&utm_campaign=fox"><img alt="faraday-corridors" width="128" title="faraday-corridors" src="./assets/docs/games/faraday-corridors.png"></a>
<a href="https://uralys.com/xoozz"><img alt="xoozz" width="128" title="xoozz" src="./assets/docs/games/xoozz.webp"></a>
<a href="https://uralys.com/avindi"><img alt="avindi" width="128" title="avindi" src="./assets/docs/games/avindi-desktop-512x512.png"></a>
<a href="https://uralys.com/battle-squares"><img alt="battle-squares" width="128" title="battle-squares" src="./assets/docs/games/battle-squares.webp"/></a>
<a href="https://x.com/battle_squares"><img alt="battle-squares" width="128" title="battle-squares" src="./assets/docs/games/battle-squares-desktop-512x512.png"></a>
<a href="https://uralys.com/lockeyland"><img alt="lockeyland" width="128" title="lockeyland" src="./assets/docs/games/lockey0-desktop-512x512.png"></a>
<a href="https://uralys.com/lockeyland"><img alt="lockeyland" width="128" title="lockeyland" src="./assets/docs/games/lockey1-desktop-512x512.png"></a>
