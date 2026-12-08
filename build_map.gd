extends Node3D
##
## Карта Челябинска: скрипт сам собирает сцену — небо и туман, солнце с тенями,
## модель города из GLB и камеру облёта.
## Управление: WASD — движение, Q/E — вниз/вверх, ПКМ — обзор,
## колесо — вперёд/назад, Shift — ускорение, F — вернуться к обзору района.
##

@export var map_path: String = "res://chelyabinsk_kurchatovsky.glb"
@export var move_speed: float = 260.0
@export var speed_boost: float = 5.0
@export var mouse_sensitivity: float = 0.0026
@export var sun_rotation_deg: Vector3 = Vector3(-52.0, -38.0, 0.0)
@export var sun_energy: float = 1.2

var camera: Camera3D
var yaw: float = 0.0
var pitch: float = -0.42
var dragging: bool = false


func _ready() -> void:
	_setup_environment()
	_setup_sun()
	_setup_map()
	_setup_camera()


func _setup_environment() -> void:
	var sky_mat: ProceduralSkyMaterial = ProceduralSkyMaterial.new()
	sky_mat.sky_top_color = Color(0.33, 0.51, 0.74)
	sky_mat.sky_horizon_color = Color(0.76, 0.83, 0.89)
	sky_mat.ground_bottom_color = Color(0.28, 0.30, 0.26)
	sky_mat.ground_horizon_color = Color(0.62, 0.66, 0.60)

	var sky: Sky = Sky.new()
	sky.sky_material = sky_mat

	var env: Environment = Environment.new()
	env.background_mode = Environment.BG_SKY
	env.sky = sky
	env.ambient_light_source = Environment.AMBIENT_SOURCE_SKY
	env.ambient_light_sky_contribution = 1.0
	env.ambient_light_energy = 0.9
	env.tonemap_mode = Environment.TONE_MAPPER_ACES
	env.ssao_enabled = true
	env.ssao_radius = 3.0
	env.ssao_intensity = 1.6
	env.fog_enabled = true
	env.fog_light_color = Color(0.80, 0.85, 0.88)
	env.fog_density = 0.00018
	env.fog_sky_affect = 0.15

	var we: WorldEnvironment = WorldEnvironment.new()
	we.name = "WorldEnvironment"
	we.environment = env
	add_child(we)


func _setup_sun() -> void:
	var sun: DirectionalLight3D = DirectionalLight3D.new()
	sun.name = "Sun"
	sun.rotation_degrees = sun_rotation_deg
	sun.light_energy = sun_energy
	sun.light_color = Color(1.0, 0.96, 0.90)
	sun.shadow_enabled = true
	sun.directional_shadow_mode = DirectionalLight3D.SHADOW_PARALLEL_4_SPLITS
	sun.directional_shadow_max_distance = 3000.0
	sun.directional_shadow_split_1 = 0.08
	sun.directional_shadow_split_2 = 0.22
	sun.directional_shadow_split_3 = 0.50
	add_child(sun)


func _setup_map() -> void:
	if not ResourceLoader.exists(map_path):
		push_error("Не найден файл модели: " + map_path)
		return
	var res: Resource = load(map_path)
	var packed: PackedScene = res as PackedScene
	if packed == null:
		push_error("Модель ещё не импортирована: " + map_path + " (дождитесь окончания импорта)")
		return
	var model: Node = packed.instantiate()
	model.name = "CityMap"
	add_child(model)


func _setup_camera() -> void:
	camera = Camera3D.new()
	camera.name = "FlyCamera"
	camera.fov = 60.0
	camera.near = 1.0
	camera.far = 20000.0
	add_child(camera)
	camera.position = Vector3(-900.0, 900.0, 1500.0)
	_apply_rotation()
	camera.make_current()


func reset_view() -> void:
	if camera == null:
		return
	camera.position = Vector3(-900.0, 900.0, 1500.0)
	yaw = 0.0
	pitch = -0.42
	_apply_rotation()


func _apply_rotation() -> void:
	if camera != null:
		camera.rotation = Vector3(pitch, yaw, 0.0)


func _unhandled_input(event: InputEvent) -> void:
	if event is InputEventMouseButton:
		var mb: InputEventMouseButton = event
		if mb.button_index == MOUSE_BUTTON_RIGHT:
			dragging = mb.pressed
			if dragging:
				Input.mouse_mode = Input.MOUSE_MODE_CAPTURED
			else:
				Input.mouse_mode = Input.MOUSE_MODE_VISIBLE
		elif mb.pressed and mb.button_index == MOUSE_BUTTON_WHEEL_UP:
			camera.position -= camera.global_transform.basis.z * 150.0
		elif mb.pressed and mb.button_index == MOUSE_BUTTON_WHEEL_DOWN:
			camera.position += camera.global_transform.basis.z * 150.0
	elif event is InputEventMouseMotion and dragging:
		var mm: InputEventMouseMotion = event
		yaw -= mm.relative.x * mouse_sensitivity
		pitch = clamp(pitch - mm.relative.y * mouse_sensitivity, deg_to_rad(-89.0), deg_to_rad(89.0))
		_apply_rotation()
	elif event is InputEventKey:
		var kb: InputEventKey = event
		if kb.pressed and not kb.echo:
			if kb.keycode == KEY_F:
				reset_view()
			elif kb.keycode == KEY_ESCAPE:
				dragging = false
				Input.mouse_mode = Input.MOUSE_MODE_VISIBLE


func _process(delta: float) -> void:
	if camera == null:
		return
	var dir: Vector3 = Vector3.ZERO
	var b: Basis = camera.global_transform.basis
	if Input.is_key_pressed(KEY_W) or Input.is_key_pressed(KEY_UP):
		dir -= b.z
	if Input.is_key_pressed(KEY_S) or Input.is_key_pressed(KEY_DOWN):
		dir += b.z
	if Input.is_key_pressed(KEY_A) or Input.is_key_pressed(KEY_LEFT):
		dir -= b.x
	if Input.is_key_pressed(KEY_D) or Input.is_key_pressed(KEY_RIGHT):
		dir += b.x
	if Input.is_key_pressed(KEY_E):
		dir += Vector3.UP
	if Input.is_key_pressed(KEY_Q):
		dir -= Vector3.UP
	if dir.length_squared() < 0.001:
		return
	var sp: float = move_speed
	if Input.is_key_pressed(KEY_SHIFT):
		sp *= speed_boost
	camera.position += dir.normalized() * sp * delta
