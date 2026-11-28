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
	var states := {}

	if FileAccess.file_exists(_state_path):
		var parsed = JSON.parse_string(FileAccess.get_file_as_string(_state_path))
		if parsed is Dictionary:
			states = parsed

	states[_state_key] = geometry

	var file := FileAccess.open(_state_path, FileAccess.WRITE)
	if file == null:
		push_warning('[WindowState] cannot write %s' % _state_path)
		return

	file.store_string(JSON.stringify(states, '  ') + '\n')
	prints('[WindowState]', _state_key, geometry.resolution, 'at', geometry.position, 'screen', geometry.screen)
