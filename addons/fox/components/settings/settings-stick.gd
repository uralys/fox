extends RefCounted

# ==============================================================================
# settings-stick.gd — the analog stick as a cursor key, for the settings screen
# and the language picker alike (fox/components/settings).
#
# One push, one step: the next step waits for the stick to rest. Controls reports
# every TURN of the latch, which a character needs and a cursor does not: held near
# a diagonal, the latch flips between two directions at the slightest tremble.
# ==============================================================================

var _controls: Node = null
var _step: Callable
var _rested: bool = false

# `step` receives a Controls.DIR_* id.
func attach(controls: Node, step: Callable) -> void:
	_controls = controls
	_step = step
	# A stick already pushed when the screen opens has to come back first.
	_rested = maxf(controls.stick_vector(false).length(), controls.stick_vector(true).length()) \
		< controls.STICK_RELEASE
	_controls.stick_direction_changed.connect(_on_stick)

func detach() -> void:
	if is_instance_valid(_controls) and _controls.stick_direction_changed.is_connected(_on_stick):
		_controls.stick_direction_changed.disconnect(_on_stick)
	_controls = null

func _on_stick(direction: int, _magnitude: float) -> void:
	if direction == -1:
		_rested = true
	elif _rested:
		_rested = false
		_step.call(direction)
