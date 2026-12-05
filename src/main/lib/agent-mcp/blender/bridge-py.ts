/**
 * The Python that runs INSIDE Blender (background mode). Two entry points share
 * one body: the bridge (a line-delimited JSON RPC loop on stdin/stdout, one
 * long-lived process per scene) and the render job (one frame range, then exit).
 * Kept as a string so the bundled MCP server needs no data files. No backticks
 * and no dollar-brace sequences in here: it is a template literal.
 */
export const BRIDGE_COMMON_PY = String.raw`
import bpy, sys, os, json, math, time, io, re, traceback, contextlib, shutil
import mathutils
from mathutils import Vector, Matrix, Euler, Quaternion

SENT = "\x1eGORA "
SCENE_PATH = os.environ.get("GORA_BLENDER_SCENE", "")
THREADS = int(os.environ.get("GORA_BLENDER_THREADS", "4"))


def reply(obj):
    data = (SENT + json.dumps(obj, default=str) + "\n").encode("utf-8")
    os.write(1, data)


def r3(values):
    return [round(float(v), 4) for v in values]


def srgb_to_linear(c):
    c = float(c)
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def parse_color(value, default=(0.8, 0.8, 0.8, 1.0)):
    """#rgb / #rrggbb / #rrggbbaa or [r, g, b(, a)] in sRGB 0..1 -> linear RGBA."""
    if value is None:
        return default
    if isinstance(value, str):
        h = value.strip().lstrip("#")
        if len(h) == 3:
            h = "".join(ch * 2 for ch in h)
        if len(h) not in (6, 8) or not re.fullmatch(r"[0-9a-fA-F]+", h):
            raise ValueError("bad color: " + value)
        ch = [int(h[i:i + 2], 16) / 255.0 for i in range(0, len(h), 2)]
        a = ch[3] if len(ch) == 4 else 1.0
        return (srgb_to_linear(ch[0]), srgb_to_linear(ch[1]), srgb_to_linear(ch[2]), a)
    seq = list(value)
    if len(seq) not in (3, 4):
        raise ValueError("color needs 3 or 4 numbers")
    a = float(seq[3]) if len(seq) == 4 else 1.0
    return (srgb_to_linear(seq[0]), srgb_to_linear(seq[1]), srgb_to_linear(seq[2]), a)


def vec3(value, default):
    if value is None:
        return Vector(default)
    seq = list(value)
    if len(seq) != 3:
        raise ValueError("expected 3 numbers")
    return Vector([float(x) for x in seq])


def euler_deg(value):
    v = vec3(value, (0, 0, 0))
    return Euler([math.radians(x) for x in v], "XYZ")


# ---------------------------------------------------------------- scene state

def snapshot():
    objs = {}
    for o in bpy.data.objects:
        d = {
            "type": o.type,
            "location": r3(o.location),
            "rotation_deg": r3([math.degrees(a) for a in o.rotation_euler]),
            "scale": r3(o.scale),
            "parent": o.parent.name if o.parent else None,
            "hidden": bool(o.hide_render or o.hide_viewport),
            "materials": [s.material.name if s.material else None for s in o.material_slots],
            "collections": [c.name for c in o.users_collection],
        }
        if o.type == "MESH":
            d["vertices"] = len(o.data.vertices)
            d["faces"] = len(o.data.polygons)
        objs[o.name] = d
    sc = bpy.context.scene
    return {
        "objects": objs,
        "materials": sorted(m.name for m in bpy.data.materials),
        "collections": sorted(c.name for c in bpy.data.collections),
        "camera": sc.camera.name if sc.camera else None,
        "frame": [sc.frame_start, sc.frame_end],
    }


def diff_snapshots(a, b):
    out = {"objects_added": [], "objects_removed": [], "objects_changed": {}, "materials_added": [], "materials_removed": []}
    for name in b["objects"]:
        if name not in a["objects"]:
            out["objects_added"].append(name)
    for name in a["objects"]:
        if name not in b["objects"]:
            out["objects_removed"].append(name)
    for name, new in b["objects"].items():
        old = a["objects"].get(name)
        if old is None:
            continue
        changed = [k for k in new if new[k] != old.get(k)]
        if changed:
            out["objects_changed"][name] = changed
    out["materials_added"] = [m for m in b["materials"] if m not in a["materials"]]
    out["materials_removed"] = [m for m in a["materials"] if m not in b["materials"]]
    if a["camera"] != b["camera"]:
        out["camera"] = {"from": a["camera"], "to": b["camera"]}
    if a["frame"] != b["frame"]:
        out["frame_range"] = {"from": a["frame"], "to": b["frame"]}
    out["empty"] = not (out["objects_added"] or out["objects_removed"] or out["objects_changed"] or out["materials_added"] or out["materials_removed"] or "camera" in out or "frame_range" in out)
    return out


def bbox_of(objs):
    lo = Vector((1e30, 1e30, 1e30))
    hi = Vector((-1e30, -1e30, -1e30))
    found = False
    for o in objs:
        if o.type in ("CAMERA", "LIGHT"):
            continue
        pts = [o.matrix_world @ Vector(c) for c in o.bound_box] if o.type != "EMPTY" else [o.matrix_world.translation]
        for p in pts:
            found = True
            for i in range(3):
                lo[i] = min(lo[i], p[i])
                hi[i] = max(hi[i], p[i])
    return (lo, hi) if found else None


def scene_info(params):
    sc = bpy.context.scene
    objects = []
    for o in bpy.data.objects:
        entry = {
            "name": o.name, "type": o.type,
            "location": r3(o.location),
            "rotation_deg": r3([math.degrees(a) for a in o.rotation_euler]),
            "scale": r3(o.scale),
            "dimensions": r3(o.dimensions),
            "parent": o.parent.name if o.parent else None,
            "materials": [s.material.name if s.material else None for s in o.material_slots],
            "collections": [c.name for c in o.users_collection],
            "hidden": bool(o.hide_render or o.hide_viewport),
        }
        if o.type == "MESH":
            entry["vertices"] = len(o.data.vertices)
            entry["faces"] = len(o.data.polygons)
        if o.type == "LIGHT":
            entry["light"] = {"type": o.data.type, "energy": o.data.energy, "color": r3(o.data.color)}
        if o.type == "CAMERA":
            entry["camera"] = {"lens_mm": o.data.lens, "type": o.data.type, "sensor_mm": o.data.sensor_width, "clip": [o.data.clip_start, o.data.clip_end]}
        objects.append(entry)
    materials = []
    for m in bpy.data.materials:
        item = {"name": m.name, "users": m.users}
        if m.node_tree:
            bsdf = m.node_tree.nodes.get("Principled BSDF")
            if bsdf:
                item["base_color"] = r3(bsdf.inputs["Base Color"].default_value)
                item["metallic"] = round(bsdf.inputs["Metallic"].default_value, 3)
                item["roughness"] = round(bsdf.inputs["Roughness"].default_value, 3)
        materials.append(item)
    bb = bbox_of(bpy.data.objects)
    us = sc.unit_settings
    return {
        "file": bpy.data.filepath,
        "blender": bpy.app.version_string,
        "scene": sc.name,
        "objects": objects,
        "materials": materials,
        "collections": [c.name for c in bpy.data.collections],
        "active_camera": sc.camera.name if sc.camera else None,
        "world": sc.world.name if sc.world else None,
        "frame_range": {"start": sc.frame_start, "end": sc.frame_end, "current": sc.frame_current, "fps": sc.render.fps},
        "units": {"system": us.system, "length": us.length_unit, "scale": us.scale_length},
        "render": {"engine": sc.render.engine, "resolution": [sc.render.resolution_x, sc.render.resolution_y, sc.render.resolution_percentage]},
        "bounds": {"min": r3(bb[0]), "max": r3(bb[1]), "size": r3(bb[1] - bb[0])} if bb else None,
    }


def file_stamp():
    try:
        st = os.stat(SCENE_PATH)
        return (st.st_mtime_ns, st.st_size)
    except OSError:
        return None


# The state of the .blend this process last loaded or wrote. Another session in the same project runs its own
# Blender on the same file; when the file changed under us, reload it before the next call, so that session's
# changes are neither lost nor overwritten by our next save.
LAST_STAMP = None


def sync_from_disk():
    global LAST_STAMP
    if not SCENE_PATH:
        return
    stamp = file_stamp()
    if stamp is not None and LAST_STAMP is not None and stamp != LAST_STAMP:
        bpy.ops.wm.open_mainfile(filepath=SCENE_PATH)
        stamp = file_stamp()
    LAST_STAMP = stamp


def save_scene():
    global LAST_STAMP
    if not SCENE_PATH:
        return False
    try:
        bpy.context.preferences.filepaths.save_version = 0
    except Exception:
        pass
    bpy.ops.wm.save_as_mainfile(filepath=SCENE_PATH, compress=False)
    LAST_STAMP = file_stamp()
    return True


def revert_scene():
    global LAST_STAMP
    if SCENE_PATH and os.path.exists(SCENE_PATH):
        bpy.ops.wm.open_mainfile(filepath=SCENE_PATH)
        LAST_STAMP = file_stamp()


def link_new(o, collection=None):
    for c in list(o.users_collection):
        c.objects.unlink(o)
    target = bpy.context.scene.collection
    if collection:
        target = bpy.data.collections.get(collection)
        if target is None:
            target = bpy.data.collections.new(collection)
            bpy.context.scene.collection.children.link(target)
    target.objects.link(o)


def get_object(name):
    o = bpy.data.objects.get(name)
    if o is None:
        raise ValueError("no object named " + repr(name) + "; existing: " + ", ".join(sorted(bpy.data.objects.keys())[:30]))
    return o


# ------------------------------------------------------------------ materials

def make_material(spec, fallback_name):
    name = spec.get("name") or fallback_name
    mat = bpy.data.materials.get(name) if spec.get("reuse", True) else None
    if mat is None:
        mat = bpy.data.materials.new(name)
    try:
        if not mat.node_tree:
            mat.use_nodes = True
    except Exception:
        pass
    bsdf = mat.node_tree.nodes.get("Principled BSDF") if mat.node_tree else None
    if bsdf is None:
        return mat
    def put(socket, value):
        if socket in bsdf.inputs:
            bsdf.inputs[socket].default_value = value
    if "base_color" in spec and spec["base_color"] is not None:
        c = parse_color(spec["base_color"])
        put("Base Color", c)
        mat.diffuse_color = c
    if "metallic" in spec and spec["metallic"] is not None:
        put("Metallic", float(spec["metallic"]))
    if "roughness" in spec and spec["roughness"] is not None:
        put("Roughness", float(spec["roughness"]))
    if "alpha" in spec and spec["alpha"] is not None:
        put("Alpha", float(spec["alpha"]))
    if spec.get("emission_color") is not None:
        put("Emission Color", parse_color(spec["emission_color"]))
        put("Emission Strength", float(spec.get("emission_strength", 1.0)))
    elif spec.get("emission_strength") is not None:
        put("Emission Strength", float(spec["emission_strength"]))
    return mat


def assign_material(o, mat):
    if o.type not in ("MESH", "CURVE", "SURFACE", "META", "FONT"):
        raise ValueError(o.name + " (" + o.type + ") cannot hold a material")
    if o.data.materials:
        o.data.materials[0] = mat
    else:
        o.data.materials.append(mat)


# ------------------------------------------------------------------- creators

PRIMITIVES = ("cube", "uv_sphere", "ico_sphere", "cylinder", "cone", "torus", "plane", "monkey", "circle", "grid")


def create_primitive(p):
    kind = p["kind"]
    size = float(p.get("size", 2.0))
    loc = tuple(vec3(p.get("location"), (0, 0, 0)))
    rot = tuple(euler_deg(p.get("rotation_degrees")))
    ops = bpy.ops.mesh
    if kind == "cube":
        ops.primitive_cube_add(size=size, location=loc, rotation=rot)
    elif kind == "uv_sphere":
        ops.primitive_uv_sphere_add(radius=size / 2, segments=int(p.get("segments", 48)), ring_count=int(p.get("segments", 48)) // 2, location=loc, rotation=rot)
    elif kind == "ico_sphere":
        ops.primitive_ico_sphere_add(radius=size / 2, subdivisions=int(p.get("subdivisions", 3)), location=loc, rotation=rot)
    elif kind == "cylinder":
        ops.primitive_cylinder_add(radius=size / 2, depth=size, vertices=int(p.get("segments", 48)), location=loc, rotation=rot)
    elif kind == "cone":
        ops.primitive_cone_add(radius1=size / 2, depth=size, vertices=int(p.get("segments", 48)), location=loc, rotation=rot)
    elif kind == "torus":
        ops.primitive_torus_add(major_radius=size / 2, minor_radius=size / 8, location=loc, rotation=rot)
    elif kind == "plane":
        ops.primitive_plane_add(size=size, location=loc, rotation=rot)
    elif kind == "monkey":
        ops.primitive_monkey_add(size=size, location=loc, rotation=rot)
    elif kind == "circle":
        ops.primitive_circle_add(radius=size / 2, vertices=int(p.get("segments", 48)), fill_type="NGON", location=loc, rotation=rot)
    elif kind == "grid":
        ops.primitive_grid_add(size=size, x_subdivisions=int(p.get("subdivisions", 10)), y_subdivisions=int(p.get("subdivisions", 10)), location=loc, rotation=rot)
    else:
        raise ValueError("unknown primitive " + repr(kind) + "; use one of " + ", ".join(PRIMITIVES))
    o = bpy.context.active_object
    if p.get("name"):
        o.name = p["name"]
    if p.get("scale") is not None:
        o.scale = vec3(p["scale"], (1, 1, 1))
    link_new(o, p.get("collection"))
    if p.get("smooth", kind in ("uv_sphere", "ico_sphere", "cylinder", "cone", "torus", "monkey")):
        o.data.polygons.foreach_set("use_smooth", [True] * len(o.data.polygons))
        o.data.update()
    spec = dict(p.get("material") or {})
    if p.get("color") is not None and "base_color" not in spec:
        spec["base_color"] = p["color"]
    if spec:
        assign_material(o, make_material(spec, o.name + "_mat"))
    return {"name": o.name, "type": o.type, "dimensions": r3(o.dimensions)}


def add_light(p):
    kind = p.get("kind", "area").upper()
    if kind not in ("SUN", "POINT", "SPOT", "AREA"):
        raise ValueError("light kind: sun, point, spot or area")
    data = bpy.data.lights.new(p.get("name") or kind.title(), kind)
    data.energy = float(p.get("energy", {"SUN": 3.0, "POINT": 1000.0, "SPOT": 1000.0, "AREA": 500.0}[kind]))
    if p.get("color") is not None:
        c = parse_color(p["color"])
        data.color = c[:3]
    if p.get("size") is not None and hasattr(data, "size"):
        data.size = float(p["size"])
    o = bpy.data.objects.new(data.name, data)
    o.location = vec3(p.get("location"), (4, -4, 6))
    if p.get("look_at") is not None:
        d = vec3(p["look_at"], (0, 0, 0)) - o.location
        o.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
    elif p.get("rotation_degrees") is not None:
        o.rotation_euler = euler_deg(p["rotation_degrees"])
    link_new_object(o)
    return {"name": o.name, "type": kind}


def link_new_object(o):
    bpy.context.scene.collection.objects.link(o)


def set_material(p):
    mat = make_material(p, p.get("name") or "Material")
    names = p.get("objects") or []
    for n in names:
        assign_material(get_object(n), mat)
    return {"material": mat.name, "assigned": names}


def delete_objects(p):
    names = p.get("names") or []
    for n in names:
        bpy.data.objects.remove(get_object(n), do_unlink=True)
    purge = bpy.data.orphans_purge(do_recursive=True) if p.get("purge", True) else None
    return {"deleted": names}


def ensure_camera(name="Camera"):
    cam = bpy.data.objects.get(name)
    if cam is None or cam.type != "CAMERA":
        data = bpy.data.cameras.new(name)
        cam = bpy.data.objects.new(name, data)
        link_new_object(cam)
    return cam


def set_camera(p):
    cam = ensure_camera(p.get("name") or "Camera")
    if p.get("location") is not None:
        cam.location = vec3(p["location"], (7, -7, 5))
    if p.get("look_at") is not None:
        d = vec3(p["look_at"], (0, 0, 0)) - cam.location
        cam.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
    elif p.get("rotation_degrees") is not None:
        cam.rotation_euler = euler_deg(p["rotation_degrees"])
    if p.get("lens_mm") is not None:
        cam.data.lens = float(p["lens_mm"])
    if p.get("orthographic") is not None:
        cam.data.type = "ORTHO" if p["orthographic"] else "PERSP"
    if p.get("ortho_scale") is not None:
        cam.data.ortho_scale = float(p["ortho_scale"])
    if p.get("make_active", True):
        bpy.context.scene.camera = cam
    return {"camera": cam.name, "location": r3(cam.location), "rotation_deg": r3([math.degrees(a) for a in cam.rotation_euler]), "lens_mm": cam.data.lens, "active": bpy.context.scene.camera == cam}


def frame_objects(p):
    names = p.get("names")
    objs = [get_object(n) for n in names] if names else list(bpy.data.objects)
    bb = bbox_of(objs)
    if bb is None:
        raise ValueError("nothing to frame: no geometry in the scene")
    lo, hi = bb
    center = (lo + hi) / 2
    radius = max((hi - lo).length / 2, 0.01)
    cam = ensure_camera(p.get("camera") or "Camera")
    az = math.radians(float(p.get("azimuth_deg", 35)))
    el = math.radians(float(p.get("elevation_deg", 25)))
    sc = bpy.context.scene
    aspect = sc.render.resolution_x / max(sc.render.resolution_y, 1)
    if cam.data.type == "ORTHO":
        cam.data.ortho_scale = radius * 2 * float(p.get("margin", 1.25))
        dist = radius * 4
    else:
        fov = 2 * math.atan(cam.data.sensor_width / (2 * cam.data.lens))
        fov_v = 2 * math.atan(math.tan(fov / 2) / aspect) if aspect >= 1 else fov
        fov_h = fov if aspect >= 1 else 2 * math.atan(math.tan(fov / 2) * aspect)
        dist = radius / math.sin(min(fov_h, fov_v) / 2) * float(p.get("margin", 1.15))
    direction = Vector((math.sin(az) * math.cos(el) * -1, math.cos(az) * math.cos(el) * -1, math.sin(el)))
    cam.location = center + direction * dist
    cam.rotation_euler = (center - cam.location).to_track_quat("-Z", "Y").to_euler()
    cam.data.clip_end = max(cam.data.clip_end, dist * 4)
    sc.camera = cam
    return {"camera": cam.name, "center": r3(center), "distance": round(dist, 3), "location": r3(cam.location)}


# -------------------------------------------------------------------- IO

def import_model(p):
    path, fmt = p["path"], p["format"]
    before = set(bpy.data.objects.keys())
    if fmt in ("glb", "gltf"):
        bpy.ops.import_scene.gltf(filepath=path)
    elif fmt == "fbx":
        bpy.ops.import_scene.fbx(filepath=path)
    elif fmt == "obj":
        bpy.ops.wm.obj_import(filepath=path)
    elif fmt == "stl":
        bpy.ops.wm.stl_import(filepath=path)
    elif fmt == "ply":
        bpy.ops.wm.ply_import(filepath=path)
    elif fmt in ("usd", "usda", "usdc", "usdz"):
        bpy.ops.wm.usd_import(filepath=path)
    else:
        raise ValueError("unsupported format " + fmt)
    new = [n for n in bpy.data.objects.keys() if n not in before]
    return {"imported_objects": new}


def export_model(p):
    path, fmt = p["path"], p["format"]
    os.makedirs(os.path.dirname(path), exist_ok=True)
    names = p.get("names")
    use_sel = bool(names) or bool(p.get("selection_only"))
    if names:
        for o in bpy.context.view_layer.objects:
            o.select_set(False)
        for n in names:
            o = get_object(n)
            o.select_set(True)
            bpy.context.view_layer.objects.active = o
    if fmt in ("glb", "gltf"):
        bpy.ops.export_scene.gltf(filepath=path, export_format="GLB" if fmt == "glb" else "GLTF_SEPARATE", use_selection=use_sel, export_apply=True)
    elif fmt == "fbx":
        bpy.ops.export_scene.fbx(filepath=path, use_selection=use_sel)
    elif fmt == "obj":
        bpy.ops.wm.obj_export(filepath=path, export_selected_objects=use_sel)
    elif fmt == "stl":
        bpy.ops.wm.stl_export(filepath=path, export_selected_objects=use_sel)
    elif fmt == "usd":
        bpy.ops.wm.usd_export(filepath=path, selected_objects_only=use_sel)
    else:
        raise ValueError("unsupported format " + fmt)
    return {"path": path, "bytes": os.path.getsize(path)}


# ------------------------------------------------------------------ rendering

def configure_cycles(sc, p):
    sc.render.engine = "CYCLES"
    sc.cycles.device = "CPU"
    sc.cycles.samples = int(p.get("samples", 24))
    sc.cycles.use_adaptive_sampling = True
    sc.cycles.use_denoising = bool(p.get("denoise", True))
    try:
        sc.cycles.denoiser = "OPENIMAGEDENOISE"
    except Exception:
        pass
    sc.render.resolution_x = int(p.get("width", 640))
    sc.render.resolution_y = int(p.get("height", 360))
    sc.render.resolution_percentage = 100
    sc.render.threads_mode = "FIXED"
    sc.render.threads = THREADS
    sc.render.film_transparent = bool(p.get("transparent", False))
    sc.render.image_settings.file_format = p.get("format", "PNG")
    if sc.render.image_settings.file_format == "PNG":
        sc.render.image_settings.color_mode = "RGBA" if sc.render.film_transparent else "RGB"


def temp_helpers(sc, bb):
    """A camera, a light and a world for a scene that has none: removed after the render."""
    made = []
    added_world = None
    if sc.camera is None:
        saved = bpy.data.objects.get("Camera")
        cam_data = bpy.data.cameras.new("_gora_tmp_cam")
        cam = bpy.data.objects.new("_gora_tmp_cam", cam_data)
        sc.collection.objects.link(cam)
        if bb:
            lo, hi = bb
            center = (lo + hi) / 2
            radius = max((hi - lo).length / 2, 0.01)
            fov = 2 * math.atan(cam_data.sensor_width / (2 * cam_data.lens))
            dist = radius / math.sin(fov / 2) * 1.2
            d = Vector((-0.55, -0.7, 0.45)).normalized()
            cam.location = center + d * dist
            cam.rotation_euler = (center - cam.location).to_track_quat("-Z", "Y").to_euler()
        sc.camera = cam
        made.append(cam)
    has_light = any(o.type == "LIGHT" and not o.hide_render for o in sc.objects)
    if not has_light:
        data = bpy.data.lights.new("_gora_tmp_sun", "SUN")
        data.energy = 3.5
        sun = bpy.data.objects.new("_gora_tmp_sun", data)
        sun.rotation_euler = (math.radians(50), math.radians(10), math.radians(35))
        sc.collection.objects.link(sun)
        made.append(sun)
    if sc.world is None:
        world = bpy.data.worlds.new("_gora_tmp_world")
        try:
            world.use_nodes = True
        except Exception:
            pass
        try:
            bg = world.node_tree.nodes["Background"]
            bg.inputs[0].default_value = (0.32, 0.34, 0.38, 1.0)
            bg.inputs[1].default_value = 1.0
        except Exception:
            pass
        sc.world = world
        added_world = world
    return made, added_world


def render_still(p):
    sc = bpy.context.scene
    keep = {
        "engine": sc.render.engine, "x": sc.render.resolution_x, "y": sc.render.resolution_y,
        "pct": sc.render.resolution_percentage, "path": sc.render.filepath, "camera": sc.camera,
        "world": sc.world, "transparent": sc.render.film_transparent,
        "fmt": sc.render.image_settings.file_format, "color_mode": sc.render.image_settings.color_mode,
        "threads_mode": sc.render.threads_mode, "threads": sc.render.threads,
    }
    cyc = {k: getattr(sc.cycles, k, None) for k in ("device", "samples", "use_adaptive_sampling", "use_denoising", "denoiser")}
    made, world = [], None
    t0 = time.time()
    try:
        configure_cycles(sc, p)
        if p.get("camera"):
            sc.camera = get_object(p["camera"])
        made, world = temp_helpers(sc, bbox_of(bpy.data.objects))
        os.makedirs(os.path.dirname(p["path"]), exist_ok=True)
        sc.render.filepath = p["path"]
        bpy.ops.render.render(write_still=True)
    finally:
        for o in made:
            data = o.data
            bpy.data.objects.remove(o, do_unlink=True)
            if data is not None and data.users == 0:
                (bpy.data.cameras if o.type == "CAMERA" else bpy.data.lights).remove(data)
        sc.world = keep["world"]
        if world is not None:
            bpy.data.worlds.remove(world)
        sc.camera = keep["camera"]
        sc.render.engine = keep["engine"]
        sc.render.resolution_x, sc.render.resolution_y, sc.render.resolution_percentage = keep["x"], keep["y"], keep["pct"]
        sc.render.filepath = keep["path"]
        sc.render.film_transparent = keep["transparent"]
        sc.render.image_settings.file_format = keep["fmt"]
        try:
            sc.render.image_settings.color_mode = keep["color_mode"]
        except Exception:
            pass
        sc.render.threads_mode, sc.render.threads = keep["threads_mode"], keep["threads"]
        for k, v in cyc.items():
            if v is not None:
                try:
                    setattr(sc.cycles, k, v)
                except Exception:
                    pass
    return {"path": p["path"], "bytes": os.path.getsize(p["path"]), "seconds": round(time.time() - t0, 2), "resolution": [int(p.get("width", 640)), int(p.get("height", 360))], "samples": int(p.get("samples", 24)), "temporary_helpers": [o.name for o in made]}


# ------------------------------------------------------------------ exec

class _Tee(io.StringIO):
    pass


def exec_code(p):
    code = p["code"]
    ns = {"bpy": bpy, "math": math, "mathutils": mathutils, "Vector": Vector, "Matrix": Matrix, "Euler": Euler, "Quaternion": Quaternion, "os": os, "json": json, "result": None, "__name__": "__gora__"}
    try:
        import bmesh
        ns["bmesh"] = bmesh
    except Exception:
        pass
    out, err = io.StringIO(), io.StringIO()
    error = None
    try:
        compiled = compile(code, "<run_python>", "exec")
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            exec(compiled, ns)
    except BaseException as e:
        tb = traceback.extract_tb(sys.exc_info()[2])
        keep = [f for f in tb if f.filename == "<run_python>"]
        lines = traceback.format_list(keep) if keep else []
        error = "Traceback (most recent call last):\n" + "".join(lines) + "".join(traceback.format_exception_only(type(e), e))
    res = ns.get("result")
    try:
        json.dumps(res)
    except Exception:
        res = repr(res)
    return {"stdout": out.getvalue(), "stderr": err.getvalue(), "result": res, "error": error}


def reset_scene(p):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    return {"reset": True}


MUTATING = {
    "exec": exec_code, "create_primitive": create_primitive, "add_light": add_light, "set_material": set_material,
    "delete_objects": delete_objects, "set_camera": set_camera, "frame_objects": frame_objects,
    "import_model": import_model, "reset": reset_scene,
}
READONLY = {"info": scene_info, "export_model": export_model, "render_still": render_still, "ping": lambda p: {"pong": True}}


def handle(op, params):
    if op != "ping":
        sync_from_disk()
    if op in READONLY:
        return {"data": READONLY[op](params)}
    if op == "save":
        return {"data": {"saved": save_scene()}}
    fn = MUTATING.get(op)
    if fn is None:
        raise ValueError("unknown op " + repr(op))
    before = snapshot()
    data = fn(params)
    failed = op == "exec" and data.get("error")
    note = None
    if failed:
        revert_scene()
        note = "The code raised: the scene was reverted to the last saved state."
        after = snapshot()
        saved = False
    else:
        after = snapshot()
        saved = bool(params.get("save", True)) and save_scene()
    return {"data": data, "diff": diff_snapshots(before, after), "saved": saved, "note": note}


def bridge_main():
    global LAST_STAMP
    if SCENE_PATH and not os.path.exists(SCENE_PATH):
        bpy.ops.wm.read_factory_settings(use_empty=True)
        os.makedirs(os.path.dirname(SCENE_PATH), exist_ok=True)
        save_scene()
    LAST_STAMP = file_stamp()
    reply({"ready": True, "blender": bpy.app.version_string, "scene": bpy.data.filepath})
    while True:
        line = sys.stdin.readline()
        if not line:
            break
        line = line.strip()
        if not line:
            continue
        rid = None
        try:
            req = json.loads(line)
            rid = req.get("id")
            if req.get("op") == "quit":
                reply({"id": rid, "ok": True, "data": {"bye": True}})
                break
            out = handle(req["op"], req.get("params") or {})
            reply({"id": rid, "ok": True, **out})
        except BaseException as e:
            reply({"id": rid, "ok": False, "error": "".join(traceback.format_exception_only(type(e), e)).strip()})


def job_main():
    spec = json.loads(os.environ["GORA_BLENDER_JOB"])
    sc = bpy.context.scene
    configure_cycles(sc, spec)
    sc.render.image_settings.file_format = spec.get("format", "PNG")
    if spec.get("camera"):
        sc.camera = get_object(spec["camera"])
    made, world = temp_helpers(sc, bbox_of(bpy.data.objects))
    out_dir = spec["out_dir"]
    os.makedirs(out_dir, exist_ok=True)
    sc.render.filepath = os.path.join(out_dir, "frame_")
    if spec.get("animation"):
        sc.frame_start, sc.frame_end = int(spec["frame_start"]), int(spec["frame_end"])
        bpy.ops.render.render(animation=True)
    else:
        sc.frame_set(int(spec.get("frame", sc.frame_current)))
        sc.render.filepath = os.path.join(out_dir, "frame_%04d" % sc.frame_current)
        bpy.ops.render.render(write_still=True)
    print("GORA_JOB_DONE")
`

export const BRIDGE_PY = `${BRIDGE_COMMON_PY}\nbridge_main()\n`
export const JOB_PY = `${BRIDGE_COMMON_PY}\njob_main()\n`
