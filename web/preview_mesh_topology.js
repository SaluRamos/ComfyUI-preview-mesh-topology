const { app } = window.comfyAPI.app;
const { api } = window.comfyAPI.api;
const MODE_PROPERTY = "Topology Preview Mode";
const previews = new WeakMap();
const topologyEdges = new WeakMap();

const style = document.createElement("style");
style.textContent = `
  .topology-preview { display:flex; flex-direction:column; height:100%; min-height:300px; background:#202020; }
  .topology-preview-toolbar { display:flex; gap:8px; padding:8px; }
  .topology-preview select { flex:1; min-width:0; }
  .topology-preview-toolbar button { cursor:pointer; }
  .topology-preview-toolbar button:disabled { cursor:default; opacity:.55; }
  .topology-preview select, .topology-preview button {
    padding:5px 8px; color:var(--input-text,#eee); background:var(--comfy-input-bg,#282828);
    border:1px solid var(--border-color,#444); border-radius:6px; font:inherit;
  }
  .topology-preview-stats { padding:0 8px 8px; color:#bbb; font-size:12px; }
  .topology-preview-viewport { flex:1; min-height:0; position:relative; overflow:hidden; }
  .topology-preview-status { margin:0; padding:8px; color:#ddd; white-space:pre-wrap; }
`;
document.head.append(style);

function clearTopologyEdges(viewer) {
  for (const edge of topologyEdges.get(viewer) ?? []) {
    edge.removeFromParent();
    edge.material.dispose();
  }
  topologyEdges.delete(viewer);
}

function applyTopologyMode(viewer, node) {
  clearTopologyEdges(viewer);
  const clay = node.properties[MODE_PROPERTY] === "clay_wireframe";
  const materialMode = clay ? "clay" : "wireframe";
  (node.properties["Model Config"] ??= {}).materialMode = materialMode;
  viewer.setMaterialMode(materialMode);
  if (clay) {
    const manager = viewer.getModelManager();
    manager.clayMaterial.polygonOffset = true;
    manager.clayMaterial.polygonOffsetFactor = 1;
    manager.clayMaterial.polygonOffsetUnits = 1;
    const meshes = [];
    manager.currentModel?.traverse(mesh => { if (mesh.isMesh) meshes.push(mesh); });
    const edges = meshes.map(mesh => {
      const edge = mesh.clone(false);
      edge.name = "TopologyWireframe";
      edge.position.set(0, 0, 0);
      edge.rotation.set(0, 0, 0);
      edge.scale.set(1, 1, 1);
      edge.material = manager.wireframeMaterial.clone();
      edge.material.color.setHex(0x202020);
      edge.material.side = 2;
      edge.raycast = () => {};
      mesh.add(edge);
      return edge;
    });
    topologyEdges.set(viewer, edges);
  }
  viewer.forceRender();
}

async function showFile(node, file, restoreCamera = false) {
  const state = previews.get(node);
  if (!state || !file?.filename) return;
  const revision = ++state.revision;
  const path = [file.subfolder, file.filename].filter(Boolean).join("/");
  node.properties["Last Time Model File"] = path;
  node.properties["Last Time Model Folder"] = file.type ?? "temp";
  state.status.textContent = "Carregando malha…";
  state.status.hidden = false;
  try {
    const viewer = await state.ready;
    if (state.disposed || revision !== state.revision) return;
    clearTopologyEdges(viewer);
    const query = new URLSearchParams({ filename: file.filename,
      subfolder: file.subfolder ?? "", type: file.type ?? "temp" });
    await viewer.loadModel(api.apiURL(`/view?${query}`));
    if (state.disposed || revision !== state.revision) return;
    if (!viewer.getModelManager().currentModel) throw new Error("O arquivo do preview não está disponível. Execute este node novamente.");
    viewer.setUpDirection("original");
    if (restoreCamera && node.properties["Camera Config"]?.state) {
      viewer.setCameraState(node.properties["Camera Config"].state);
    }
    applyTopologyMode(viewer, node);
    state.status.hidden = true;
  } catch (error) {
    if (state.disposed || revision !== state.revision) return;
    state.status.textContent = `Preview Mesh Topology: ${error.message}`;
    console.error("Preview Mesh Topology:", error);
  }
}

function updateStats(node, stats) {
  const state = previews.get(node);
  if (!state) return;
  stats = Array.isArray(stats) ? stats[0] : stats;
  if (!stats || ![stats.vertices, stats.edges, stats.faces].every(Number.isFinite)) stats = null;
  state.stats.textContent = stats
    ? `Vértices: ${Number(stats.vertices).toLocaleString("pt-BR")}  |  Arestas: ${Number(stats.edges).toLocaleString("pt-BR")}  |  Faces: ${Number(stats.faces).toLocaleString("pt-BR")}`
    : "Estatísticas disponíveis após executar o node.";
  node.properties["Mesh Statistics"] = stats ?? null;
}

function updateExports(node, exports, preview) {
  const state = previews.get(node);
  if (!state) return;
  state.exports = { ...(exports ?? {}), ...(preview ? { glb: preview } : {}) };
  node.properties["Last Export Files"] = state.exports;
  state.exportButton.disabled = !Object.keys(state.exports).length;
}

async function downloadExport(node) {
  const state = previews.get(node);
  const file = state?.exports?.[state.exportFormat.value];
  if (!file) {
    state.status.hidden = false;
    state.status.textContent = "Execute o node novamente para preparar este formato.";
    return;
  }
  state.exportButton.disabled = true;
  state.status.hidden = false;
  state.status.textContent = "Escolha onde salvar na janela do Windows…";
  try {
    const response = await api.fetchApi("/mesh_topology/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: file.filename })
    });
    if (response.status === 404) throw new Error("Reinicie o ComfyUI e execute este node novamente.");
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? `Erro ${response.status}`);
    state.status.textContent = result.cancelled ? "Exportação cancelada." : `Salvo em: ${result.path}`;
  } catch (error) {
    state.status.hidden = false;
    state.status.textContent = `Exportação: ${error.message}`;
  } finally {
    state.exportButton.disabled = false;
  }
}

function createPreview(node) {
  const root = document.createElement("div");
  root.className = "topology-preview";
  const toolbar = document.createElement("div");
  toolbar.className = "topology-preview-toolbar";
  const select = document.createElement("select");
  select.setAttribute("aria-label", "Mesh topology display mode");
  for (const [value, label] of [["wireframe", "Wireframe Mesh Transparent"], ["clay_wireframe", "Clay Wireframe"]]) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    select.append(option);
  }
  select.value = node.properties[MODE_PROPERTY] === "clay_wireframe" ? "clay_wireframe" : "wireframe";
  node.properties[MODE_PROPERTY] = select.value;
  const fit = document.createElement("button");
  fit.textContent = "Enquadrar";
  const exportFormat = document.createElement("select");
  exportFormat.setAttribute("aria-label", "Formato de exportação");
  for (const format of ["fbx", "obj", "glb"]) {
    const option = document.createElement("option");
    option.value = format;
    option.textContent = format.toUpperCase();
    exportFormat.append(option);
  }
  const exportButton = document.createElement("button");
  exportButton.textContent = "Exportar 3D";
  exportButton.disabled = true;
  const stats = document.createElement("div");
  stats.className = "topology-preview-stats";
  const viewport = document.createElement("div");
  viewport.className = "topology-preview-viewport";
  const status = document.createElement("p");
  status.className = "topology-preview-status";
  status.textContent = "Execute o node para visualizar a malha.";
  toolbar.append(select, fit, exportFormat, exportButton);
  root.append(toolbar, stats, viewport, status);
  const state = { root, viewport, status, stats, revision: 0, disposed: false, viewer: null,
    exports: node.properties["Last Export Files"] ?? null, exportFormat, exportButton };
  exportButton.disabled = !state.exports;
  previews.set(node, state);
  updateStats(node, node.properties["Mesh Statistics"]);
  const widget = node.addDOMWidget("image", "TOPOLOGY_PREVIEW_3D", root, {
    serialize: false, hideOnZoom: false, getMinHeight: () => 400
  });
  widget.serializeValue = () => undefined;
  for (const event of ["pointerdown", "mousedown", "wheel"]) {
    root.addEventListener(event, e => e.stopPropagation());
  }
  state.ready = Promise.resolve().then(async () => {
    let factory = window.comfyAPI.createLoad3d?.createLoad3d;
    let viewer;
    const options = { getZoomScale: () => app.canvas?.ds?.scale ?? 1 };
    if (factory) {
      viewer = factory(viewport, options);
    } else {
      const response = await api.fetchApi("/mesh_topology/viewer_module");
      if (!response.ok) throw new Error("Módulo 3D indisponível. Reinicie o ComfyUI após atualizar o node.");
      const { url } = await response.json();
      factory = (await import(url)).createLoad3d;
      if (!factory) throw new Error("A interface do ComfyUI não oferece um visualizador 3D compatível.");
      if (state.disposed) return null;
      viewer = factory(viewport, {
        fetchApi: (route, init) => api.fetchApi(route, init),
        getPLYEngine: () => "three",
        resolveImageURL: path => api.apiURL(`/view?${new URLSearchParams({ filename: path })}`)
      }, options);
    }
    if (state.disposed) { viewer.remove(); return null; }
    state.viewer = viewer;
    return viewer;
  });
  state.ready.catch(error => { status.textContent = error.message; });
  viewport.addEventListener("pointerenter", () => state.viewer?.updateStatusMouseOnScene(true));
  viewport.addEventListener("pointerleave", () => state.viewer?.updateStatusMouseOnScene(false));
  select.addEventListener("change", () => {
    node.properties[MODE_PROPERTY] = select.value;
    if (state.viewer) applyTopologyMode(state.viewer, node);
  });
  fit.addEventListener("click", () => state.viewer?.fitToViewer());
  exportButton.addEventListener("click", () => downloadExport(node));

  const onRemoved = node.onRemoved;
  node.onRemoved = function (...args) {
    state.disposed = true;
    if (state.viewer) {
      clearTopologyEdges(state.viewer);
      state.viewer.remove();
    }
    previews.delete(node);
    return onRemoved?.apply(this, args);
  };
  const onSerialize = node.onSerialize;
  node.onSerialize = function (...args) {
    if (state.viewer?.getModelManager().currentModel) {
      node.properties["Camera Config"] = { state: state.viewer.getCameraState() };
    }
    return onSerialize?.apply(this, args);
  };
  node.setSize([Math.max(node.size[0], 400), Math.max(node.size[1], 550)]);
  const saved = node.properties["Last Time Model File"];
  if (saved) {
    const parts = saved.replaceAll("\\", "/").split("/");
    showFile(node, { filename: parts.pop(), subfolder: parts.join("/"),
      type: node.properties["Last Time Model Folder"] ?? "temp" }, true);
  }
}

app.registerExtension({
  name: "Comfy.PreviewMeshTopology",
  nodeCreated(node) {
    if (node.comfyClass !== "PreviewMeshTopology" && node.constructor.comfyClass !== "PreviewMeshTopology") return;
    createPreview(node);
    const onExecuted = node.onExecuted;
    node.onExecuted = function (output) {
      onExecuted?.apply(this, arguments);
      updateStats(node, output.stats);
      updateExports(node, output.exports, output["3d"]?.[0]);
      showFile(node, output["3d"]?.[0]);
    };
  },
  onNodeOutputsUpdated(outputs) {
    for (const [id, output] of Object.entries(outputs)) {
      const node = app.graph?.getNodeById(id);
      if (node && previews.has(node)) {
        updateStats(node, output.stats);
      updateExports(node, output.exports, output["3d"]?.[0]);
        showFile(node, output["3d"]?.[0]);
      }
    }
  }
});

