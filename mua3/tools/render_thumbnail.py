#!/usr/bin/env python3
"""Blender headless thumbnail renderer for an exported GLB.

Usage:
    blender --background --factory-startup --python render_thumbnail.py -- model.glb output.png
"""

from __future__ import annotations

import sys
from pathlib import Path

import bpy
from mathutils import Matrix, Vector


def reset_scene() -> None:
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for datablocks in (bpy.data.meshes, bpy.data.materials, bpy.data.images, bpy.data.armatures):
        for datablock in list(datablocks):
            if datablock.users == 0:
                datablocks.remove(datablock)


def bounds() -> tuple[Vector, Vector, Vector]:
    points: list[Vector] = []
    for obj in bpy.context.scene.objects:
        # Só a malha define o enquadramento: a bound box da armature inclui
        # ossos soltos e deixa o personagem minúsculo no quadro.
        if obj.type != "MESH":
            continue
        for corner in obj.bound_box:
            points.append(obj.matrix_world @ Vector(corner))
    if not points:
        raise ValueError("GLB não contém geometria renderizável")
    minimum = Vector(tuple(min(point[axis] for point in points) for axis in range(3)))
    maximum = Vector(tuple(max(point[axis] for point in points) for axis in range(3)))
    return minimum, maximum, maximum - minimum


def add_camera(center: Vector, size: Vector) -> None:
    camera_data = bpy.data.cameras.new("ThumbnailCamera")
    camera = bpy.data.objects.new("ThumbnailCamera", camera_data)
    bpy.context.scene.collection.objects.link(camera)
    bpy.context.scene.camera = camera
    camera_data.type = "ORTHO"
    camera_data.ortho_scale = max(size.x, size.y, size.z) * 1.12
    # No Blender o importador glTF deixa o modelo em Z-up, de frente para -Y.
    direction = Vector((0.45, -1.0, 0.30)).normalized()
    camera.location = center + direction * max(size.length * 3.0, 5.0)
    forward = (center - camera.location).normalized()
    right = forward.cross(Vector((0.0, 0.0, 1.0))).normalized()
    up = right.cross(forward).normalized()
    camera.rotation_euler = Matrix((right, up, -forward)).transposed().to_euler()
    camera_data.lens = 50
    camera_data.clip_start = 0.01
    camera_data.clip_end = 2000


def add_light(name: str, location: Vector, energy: float, size: float) -> None:
    data = bpy.data.lights.new(name, "AREA")
    data.energy = energy
    data.shape = "DISK"
    data.size = size
    light = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(light)
    light.location = location
    light.rotation_euler = (Vector((0, 1, 0)) - location).to_track_quat("-Z", "Y").to_euler()


def simplify_materials() -> None:
    """Usa somente o mapa de cor real, com UV explícito, na thumbnail."""
    replacements: dict[object, object] = {}
    for material in list(bpy.data.materials):
        if not material.name.startswith("Material_") or not material.use_nodes:
            continue
        principled = material.node_tree.nodes.get("Principled BSDF")
        if principled is None:
            continue
        socket = principled.inputs["Base Color"]
        image = None
        while socket.is_linked:
            node = socket.links[0].from_node
            if node.type == "TEX_IMAGE":
                image = node.image
                break
            if node.type != "MIX":
                break
            color_inputs = [item for item in node.inputs if item.name == "A" and item.is_linked]
            if not color_inputs:
                break
            socket = color_inputs[0].links[0].from_socket
        if image is None:
            continue
        replacement = bpy.data.materials.new(f"Thumbnail_{material.name}")
        replacement.use_nodes = True
        nodes = replacement.node_tree.nodes
        shader = nodes.get("Principled BSDF")
        texture = nodes.new("ShaderNodeTexImage")
        texture.image = image
        uv = nodes.new("ShaderNodeTexCoord")
        replacement.node_tree.links.new(uv.outputs["UV"], texture.inputs["Vector"])
        replacement.node_tree.links.new(texture.outputs["Color"], shader.inputs["Base Color"])
        shader.inputs["Roughness"].default_value = 0.95
        # O especular padrão (IOR 1.45) adiciona um véu branco e deixa o
        # vermelho do traje salmão. A thumbnail deve mostrar o albedo.
        specular = shader.inputs.get("Specular IOR Level")
        if specular is not None:
            specular.default_value = 0.1
        replacements[material] = replacement
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        for slot in obj.material_slots:
            replacement = replacements.get(slot.material)
            if replacement is not None:
                slot.material = replacement


def main() -> None:
    arguments = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    if len(arguments) != 2:
        raise SystemExit("Uso: blender --background --python render_thumbnail.py -- model.glb output.png")
    source, output = (Path(argument).resolve() for argument in arguments)
    if not source.is_file():
        raise FileNotFoundError(source)
    reset_scene()
    bpy.ops.import_scene.gltf(filepath=str(source))
    simplify_materials()
    # A posição de bind já contém a malha final. Desativa o modifier do
    # importador para evitar que ele reaplique o skin e deforme a thumbnail.
    for obj in bpy.context.scene.objects:
        if obj.type == "MESH":
            for modifier in obj.modifiers:
                if modifier.type == "ARMATURE":
                    modifier.show_viewport = False
                    modifier.show_render = False
    bpy.context.view_layer.update()
    minimum, maximum, size = bounds()
    center = (minimum + maximum) * 0.5
    add_camera(center, size)
    scale = max(size.length, 1.0)
    # Cenários são grandes e dispersos: luzes distantes com energia maior
    # evitam que a miniatura saia quase preta (personagens seguem iguais).
    energy_scale = 1.0
    if scale > 8.0:
        energy_scale = 12.0
    add_light("Key", center + Vector((0.5, -0.7, 0.9)) * scale, 650 * energy_scale, scale * 0.45)
    add_light("Fill", center + Vector((-0.7, -0.3, 0.5)) * scale, 320 * energy_scale, scale * 0.4)
    add_light("Rim", center + Vector((0.0, 0.8, 0.7)) * scale, 450 * energy_scale, scale * 0.35)

    scene = bpy.context.scene
    engines = {
        item.identifier
        for item in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items
    }
    if "BLENDER_EEVEE" not in engines:
        raise RuntimeError("Blender sem Eevee não consegue renderizar as texturas")
    scene.render.engine = "BLENDER_EEVEE"
    # AgX lava cores saturadas (o traje saía rosa pastel). Standard preserva o
    # tom do albedo, que é o que o viewer three.js mostra.
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0
    scene.view_settings.gamma = 1.0
    scene.world.use_nodes = True
    background = next(
        node for node in scene.world.node_tree.nodes if node.type == "BACKGROUND"
    )
    background.inputs["Color"].default_value = (0.08, 0.08, 0.08, 1.0)
    background.inputs["Strength"].default_value = 0.8 if scale > 8.0 else 0.35
    scene.render.resolution_x = 512
    scene.render.resolution_y = 512
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = False
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.filepath = str(output)
    scene.render.image_settings.color_depth = "8"
    for material in bpy.data.materials:
        material.use_backface_culling = False
    output.parent.mkdir(parents=True, exist_ok=True)
    bpy.context.view_layer.update()
    bpy.ops.render.render(write_still=True)
    print(f"Thumbnail: {output}")


if __name__ == "__main__":
    main()
