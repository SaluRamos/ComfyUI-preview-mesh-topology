from io import BytesIO
from pathlib import Path
from uuid import uuid4
import asyncio
import json
import re
import shutil
import subprocess

from aiohttp import web
from server import PromptServer

import folder_paths
import trimesh
from comfy_api.latest import Types
from comfy_extras.nodes_save_3d import mesh_item_to_glb_bytes


def save_with_dialog(source):
    result = subprocess.run(
        ["powershell.exe", "-NoProfile", "-STA", "-ExecutionPolicy", "Bypass",
         "-File", str(Path(__file__).with_name("save_mesh_dialog.ps1")),
         "-FileName", source.name, "-Extension", source.suffix[1:]],
        capture_output=True, encoding="utf-8", creationflags=subprocess.CREATE_NO_WINDOW,
    )
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or "Não foi possível abrir a janela Salvar como.")
    destination = json.loads(result.stdout.strip())
    if destination is None:
        return {"cancelled": True}
    if Path(destination).resolve() != source.resolve():
        shutil.copyfile(source, destination)
    return {"path": destination}


@PromptServer.instance.routes.get("/mesh_topology/viewer_module")
async def viewer_module(request):
    # The frontend bundles the public factory under a version-specific hash.
    assets = Path(PromptServer.instance.web_root) / "assets"
    for module in assets.glob("createLoad3d-*.js"):
        try:
            content = module.read_text(encoding="utf-8")
        except OSError:
            continue
        if len(content) < 4096 and "as createLoad3d" in content:
            return web.json_response({"url": f"/assets/{module.name}"})
    return web.json_response({"error": "Módulo 3D do ComfyUI não encontrado."}, status=404)


@PromptServer.instance.routes.post("/mesh_topology/save")
async def save_mesh(request):
    payload = await request.json()
    filename = payload.get("filename", "")
    if not isinstance(filename, str) or not re.fullmatch(r"topology_[0-9a-f]{32}\.(fbx|obj|glb)", filename):
        return web.json_response({"error": "Arquivo de exportação inválido."}, status=400)
    source = Path(folder_paths.get_temp_directory()) / "mesh_topology" / filename
    if not source.is_file():
        return web.json_response({"error": "Execute o node novamente para preparar os arquivos."}, status=404)
    try:
        result = await asyncio.to_thread(save_with_dialog, source)
        return web.json_response(result)
    except Exception as error:
        return web.json_response({"error": str(error)}, status=500)


def mesh_to_fbx(mesh):
    vertices = mesh.vertices.reshape(-1).tolist()
    faces = mesh.faces
    polygon_indices = []
    for face in faces:
        polygon_indices.extend(int(index) for index in face[:-1])
        polygon_indices.append(-int(face[-1]) - 1)

    vertex_data = ",".join(format(float(value), ".9g") for value in vertices)
    face_data = ",".join(str(index) for index in polygon_indices)
    return f'''; FBX 7.4.0 project file
FBXHeaderExtension:  {{
    FBXHeaderVersion: 1003
    FBXVersion: 7400
    Creator: "ComfyUI Preview Mesh Topology"
}}
GlobalSettings:  {{
    Version: 1000
    Properties70:  {{
        P: "UpAxis", "int", "Integer", "",1
        P: "UpAxisSign", "int", "Integer", "",1
        P: "FrontAxis", "int", "Integer", "",2
        P: "FrontAxisSign", "int", "Integer", "",1
        P: "CoordAxis", "int", "Integer", "",0
        P: "CoordAxisSign", "int", "Integer", "",1
        P: "UnitScaleFactor", "double", "Number", "",1
    }}
}}
Definitions:  {{
    Version: 100
    Count: 2
    ObjectType: "Geometry" {{ Count: 1 }}
    ObjectType: "Model" {{ Count: 1 }}
}}
Objects:  {{
    Geometry: 1000001, "Geometry::Mesh", "Mesh" {{
        GeometryVersion: 124
        Vertices: *{len(vertices)} {{ a: {vertex_data} }}
        PolygonVertexIndex: *{len(polygon_indices)} {{ a: {face_data} }}
    }}
    Model: 1000002, "Model::Mesh", "Mesh" {{
        Version: 232
        Properties70:  {{
            P: "InheritType", "enum", "", "",0
        }}
        Shading: T
        Culling: "CullingOff"
    }}
}}
Connections:  {{
    C: "OO",1000001,1000002
    C: "OO",1000002,0
}}
'''.encode("utf-8")


def export_mesh_files(data, directory, stem):
    scene = trimesh.load(BytesIO(data), file_type="glb", force="scene")
    mesh = scene.dump(concatenate=True) if isinstance(scene, trimesh.Scene) else scene
    exports = {}
    for extension, contents in (
        ("obj", mesh.export(file_type="obj").encode("utf-8")),
        ("fbx", mesh_to_fbx(mesh)),
    ):
        name = f"{stem}.{extension}"
        (directory / name).write_bytes(contents)
        exports[extension] = {"filename": name, "subfolder": "mesh_topology", "type": "temp"}
    stats = {"vertices": len(mesh.vertices), "edges": len(mesh.edges_unique), "faces": len(mesh.faces)}
    return exports, stats


class PreviewMeshTopology:
    CATEGORY = "3d/preview"
    FUNCTION = "execute"
    RETURN_TYPES = ()
    OUTPUT_NODE = True
    DESCRIPTION = "Interactive mesh topology viewer. Orbit, zoom and inspect triangle edges in wireframe mode. Uses temporary files and leaves the input unchanged."

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"mesh": ("MESH,TRIMESH",)}}

    def execute(self, mesh):
        if isinstance(mesh, Types.MESH):
            count = len(mesh.vertices)
        elif isinstance(mesh, trimesh.Trimesh):
            count = 1
        else:
            raise TypeError("Connect a MESH or TRIMESH.")
        directory = Path(folder_paths.get_temp_directory()) / "mesh_topology"
        directory.mkdir(parents=True, exist_ok=True)
        results = []
        exports = None
        stats = None
        for index in range(count):
            data = mesh_item_to_glb_bytes(mesh, index) if isinstance(mesh, Types.MESH) else mesh.export(file_type="glb")
            if data is None:
                continue
            stem = f"topology_{uuid4().hex}"
            name = f"{stem}.glb"
            (directory / name).write_bytes(data)
            results.append({"filename": name, "subfolder": "mesh_topology", "type": "temp"})
            if exports is None:
                exports, stats = export_mesh_files(data, directory, stem)
        if not results:
            raise ValueError("The mesh is empty.")
        return {"ui": {"3d": results, "exports": exports, "stats": [stats]}, "result": ()}


NODE_CLASS_MAPPINGS = {"PreviewMeshTopology": PreviewMeshTopology}
NODE_DISPLAY_NAME_MAPPINGS = {"PreviewMeshTopology": "Preview Mesh Topology"}
WEB_DIRECTORY = "./web"
