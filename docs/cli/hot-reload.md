# ▶️ running your game

```sh
fox run:editor   # open Godot Editor on your main scene
fox run:game     # run the game, watching your files
```

## hot reload

`fox run:game` watches your project files (`.gd`, `.tscn`, `.cfg`, `.json`, `.yml`) and hot reloads the current scene when a change is detected.

Instead of killing and restarting the Godot process, it writes a `.hot-reload` trigger file. The `HotReload` autoload inside Godot detects this file and calls `Router.reloadCurrentScene()`, which re-instantiates the current scene without closing the window.

### setup

Add `HotReload` to your project's `[autoload]` section in `project.godot`:

```ini
[autoload]

HotReload="*res://addons/fox/autoloads/hot-reload.gd"
```

Add `.hot-reload` and `.nav-state` to your `.gitignore`.

### ignoring folders

`.worktrees/` and `.godot/` are always ignored. To skip additional folders (tooling, generated data, sub-projects), list them in `run:game.ignored` of your `fox.config.json`:

```json
{
  "run:game": {
    "ignored": ["solutions"]
  }
}
```

### limitations

In standalone mode, GDScript files are compiled on load. Hot reload works well for data changes (JSON, resources) and `.tscn` scenes. For `.gd` script changes, the scene is re-instantiated but scripts in memory may not update — use `r` for a full restart in that case.

## window state (WindowState)

`fox run:game` relaunches the game in the window the previous run was left in: same size, same position, same screen, on the first launch as on every `r` restart.

The `WindowState` autoload records the window's geometry once it stops moving or resizing, into `.window-state` (JSON), one entry per run key: the env written by `fox switch` in `override.cfg`, and the resolution profile (`--steamdeck`, `--desktop`, or `default`). The game restores the saved entry itself at boot (the window opens on the saved screen, then takes its saved size and position): passing them on the command line misplaces the window on macOS with screens of different densities. A saved entry wins over `position` and `screen` of `run:game`; delete the file to fall back to the config.

```json
{"debug:default":{"resolution":"484x1720","position":"2560,40","screen":1}}
```

The autoload only writes when launched by `fox run:game` (it reads `FOX_WINDOW_STATE` and `FOX_WINDOW_STATE_KEY` from the environment): an editor run, an export or a headless harness never touches the file.

The plugin registers `WindowState` by default, like `G`, `DEBUG` and `Gesture`: a game has nothing to declare.

Add `.window-state` to your `.gitignore`.

## navigation state (NavState)

The Router persists a typed `NavState` (`addons/fox/core/nav-state.gd`) to `.nav-state` (JSON). It stores the current scene path and a `path` array representing nested sub-view segments — similar to outlets in Ember.js or React Router.

On hot reload or full restart (`r`), the app restores the last visited scene and navigates to the exact sub-view.

**NavState JSON example:**

```json
{"scene_path":"res://src/screens/storybook.tscn","path":["Focal Blur"]}
```

**Router API:**

- `Router.getNavPath() -> Array` — read the current path segments
- `Router.setNavPath(path: Array)` — update and persist the path
- `Router.restoreOrDefault(defaultAction: Callable)` — restore nav state on startup, or call default

**Scene pattern — each scene reads/writes its own path segments:**

```gdscript
func onOpen(options = {}):
    var navPath = Router.getNavPath()
    if not navPath.is_empty():
        selectedEntry = navPath[0]        # restore from navPath
    else:
        selectedEntry = __.GetOr('default', 'entry', options)  # normal nav
    Router.setNavPath([selectedEntry])

func _onSubViewSelected(name: String):
    Router.setNavPath([selectedEntry, name])  # nested sub-view
```

**Startup (main.gd) — use `restoreOrDefault` in debug mode:**

```gdscript
func run():
    Router.restoreOrDefault(func(): Router.openHome())
```

## shortcuts

- `r` — full restart (kills and relaunches Godot, useful when hot reload is not enough)
- `ctrl + c` — stop the game
