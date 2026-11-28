extends Node

# Records the window's last geometry (size, position, screen) for `fox run:game`,
# which relaunches the next run, and every `r` restart, exactly there.
#
# Only active when the CLI asks for it: `fox run:game` passes the state file in
# FOX_WINDOW_STATE and the run's key (env and resolution profile, e.g.
# `debug:default`) in FOX_WINDOW_STATE_KEY, so an editor run, an export or a
# headless harness never writes anything.
#
# Polled rather than signalled: the root Window has no "moved" signal, and a
# move without a resize would never be recorded.
#
# The game restores the window itself, through the same DisplayServer calls that
# read it: on macOS with screens of different densities, Godot divides
# `--resolution` and `--position` by the highest screen scale while
# window_get_size() returns the current screen's pixels, so the command line
# alone reopens the window at the wrong size and place. The CLI passes only
# `--screen`, so the window opens on the right screen before it is placed.

# ------------------------------------------------------------------------------

const POLL_SECONDS := 0.5

var _state_path := ''
var _state_key := ''
var _last_written := {}
var _pending := {}

# ------------------------------------------------------------------------------

func _ready():
	_state_path = OS.get_environment('FOX_WINDOW_STATE')
	_state_key = OS.get_environment('FOX_WINDOW_STATE_KEY')

	if _state_path.is_empty() or _state_key.is_empty():
		return

	if DisplayServer.get_name() == 'headless' or OS.has_feature('web'):
		return

	await _restore()
	_last_written = _current_geometry()

	var timer := Timer.new()
	timer.wait_time = POLL_SECONDS
	timer.timeout.connect(_poll)
	add_child(timer)
	timer.start()

# ------------------------------------------------------------------------------

# A geometry is written once it has stayed the same for one poll, so a drag or a
# live resize writes its final state only, not every intermediate frame.
func _poll():
	if DisplayServer.window_get_mode() != DisplayServer.WINDOW_MODE_WINDOWED:
		return

	var geometry := _current_geometry()

	if geometry == _last_written:
		_pending = {}
		return

	if geometry != _pending:
		_pending = geometry
		return

	_write(geometry)
	_last_written = geometry
	_pending = {}

# ------------------------------------------------------------------------------

func _read_states() -> Dictionary:
	if not FileAccess.file_exists(_state_path):
		return {}

	var parsed = JSON.parse_string(FileAccess.get_file_as_string(_state_path))
	return parsed if parsed is Dictionary else {}

# ------------------------------------------------------------------------------

static func _parse_pair(text: String, separator: String) -> Variant:
	var parts := text.split(separator)
	if parts.size() != 2 or not parts[0].is_valid_int() or not parts[1].is_valid_int():
		return null
	return Vector2i(parts[0].to_int(), parts[1].to_int())

# ------------------------------------------------------------------------------

# Placed first, then sized: moving the window onto a screen of another density
# makes macOS rescale it, and the size posed after the move is the one kept.
func _restore():
	var saved = _read_states().get(_state_key)
	if not saved is Dictionary:
		return

	var size = _parse_pair(str(saved.get('resolution', '')), 'x')
	var position = _parse_pair(str(saved.get('position', '')), ',')
	if size == null or position == null:
		return

	DisplayServer.window_set_position(position)
	await get_tree().process_frame
	DisplayServer.window_set_size(size)
	DisplayServer.window_set_position(position)
	await get_tree().process_frame

# ------------------------------------------------------------------------------

func _current_geometry() -> Dictionary:
	var size := DisplayServer.window_get_size()
	var position := DisplayServer.window_get_position()

	return {
		'resolution': '%dx%d' % [size.x, size.y],
		'position': '%d,%d' % [position.x, position.y],
		'screen': DisplayServer.window_get_current_screen(),
	}

# ------------------------------------------------------------------------------

func _write(geometry: Dictionary):
	var states := _read_states()
	states[_state_key] = geometry

	var file := FileAccess.open(_state_path, FileAccess.WRITE)
	if file == null:
		push_warning('[WindowState] cannot write %s' % _state_path)
		return

	file.store_string(JSON.stringify(states, '  ') + '\n')
	prints('[WindowState]', _state_key, geometry.resolution, 'at', geometry.position, 'screen', geometry.screen)
