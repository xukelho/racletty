// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Box3, Mesh, Points, Vector3 } from "three";
import { disposeModel, readModel } from "./readModel";
import { maxModelBytes, phaseFiles, type ModelFormat } from "./modelFiles";
import type { ProjectDocument } from "../../api/projects";

const triangle = new Float32Array([0, 0, 0, 2, 0, 0, 0, 3, 0]);
const obj = "o Test\nv 0 0 0\nv 2 0 0\nv 0 3 0\nf 1 2 3\n";
const stl = "solid Test\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 2 0 0\nvertex 0 3 0\nendloop\nendfacet\nendsolid Test";
const ply = (faces: boolean) => [
  "ply", "format ascii 1.0", "element vertex 3", "property float x", "property float y", "property float z",
  ...(faces ? ["element face 1", "property list uchar int vertex_indices"] : []),
  "end_header", "0 0 0", "2 0 0", "0 3 0", faces ? "3 0 1 2\n" : "",
].join("\n");

function gltf(uri?: string) {
  return JSON.stringify({
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ uri, byteLength: triangle.byteLength }], bufferViews: [{ buffer: 0, byteLength: triangle.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [2, 3, 0] }],
  });
}

function glb() {
  const json = gltf();
  const padded = json.padEnd(Math.ceil(json.length / 4) * 4, " ");
  return new Blob([
    new Uint32Array([0x46546c67, 2, 28 + padded.length + triangle.byteLength, padded.length, 0x4e4f534a]),
    padded, new Uint32Array([triangle.byteLength, 0x004e4942]), triangle,
  ]);
}

// FileLoader reports browser progress while reading data and blob URLs.
beforeEach(() => vi.stubGlobal("ProgressEvent", Event));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("3D documents", () => {
  const models: [ModelFormat, Blob][] = [
    ["glb", glb()], ["obj", new Blob([obj])], ["stl", new Blob([stl])], ["ply", new Blob([ply(true)])],
    ["gltf", new Blob([gltf("data:application/octet-stream;base64," + Buffer.from(triangle.buffer).toString("base64"))])],
  ];

  it.each(models)("preserves the source dimensions when parsing %s", async (format, blob) => {
    const { root } = await readModel(format, blob, new AbortController().signal);
    const size = new Box3().setFromObject(root).getSize(new Vector3());
    expect(size.toArray()).toEqual([2, 3, 0]);
    disposeModel(root);
  });

  it("preserves point clouds instead of inventing triangles", async () => {
    const { root } = await readModel("ply", new Blob([ply(false)]), new AbortController().signal);
    expect(root).toBeInstanceOf(Points);
    disposeModel(root);
  });

  it("uses the phase document ID for a relative buffer and revokes its temporary URL", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    const doc: ProjectDocument = {
      id: "mesh", phaseId: 3, status: "Available", fileName: "floor 1.bin", length: triangle.byteLength,
      contentType: "application/octet-stream", isVisible: true, createdBy: 1, createdByDisplayName: "Rui", createdAt: "", uploadedAt: null,
    };
    const signal = new AbortController().signal;
    fetch.mockResolvedValueOnce(new Response(triangle));
    const { root } = await readModel("gltf", new Blob([gltf("assets/floor%201.bin")]), signal, phaseFiles("7", [doc]));
    expect(fetch).toHaveBeenNthCalledWith(1, "/api/projects/7/documents/mesh/content", { signal });
    expect(revoke).toHaveBeenCalledWith(expect.stringMatching(/^blob:/));
    disposeModel(root);
    await expect(phaseFiles("7", [doc, doc])(doc.fileName, signal, maxModelBytes)).rejects.toThrow("vários ficheiros");
  });

  it.each(["https://example.org/model.bin", "//example.org/model.bin", "file:///tmp/1.bin", "../1.bin", "%2e%2e/1.bin", "blob:unused"])("rejects non-local reference %s", async uri => {
    const read = vi.fn();
    const fetch = vi.spyOn(globalThis, "fetch");
    await expect(readModel("gltf", new Blob([gltf(uri)]), new AbortController().signal, read)).rejects.toThrow("referências externas");
    expect(read).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps OBJ geometry if the MTL is unavailable and frees its resources on close", async () => {
    const { root, warning } = await readModel("obj", new Blob(["mtllib missing.mtl\n", obj]), new AbortController().signal);
    expect(warning).toContain("materiais");
    const mesh = root.children[0];
    expect(mesh).toBeInstanceOf(Mesh);
    if (!(mesh instanceof Mesh)) return;
    const geometry = vi.spyOn(mesh.geometry, "dispose");
    const material = vi.spyOn(mesh.material, "dispose");
    disposeModel(root);
    expect(geometry).toHaveBeenCalledOnce();
    expect(material).toHaveBeenCalledOnce();
  });

  it("reports missing geometry resources and rejects truncated binary data", async () => {
    const signal = new AbortController().signal;
    await expect(readModel("gltf", new Blob([gltf("floor.bin")]), signal)).rejects.toThrow("floor.bin");
    await expect(readModel("stl", new Blob([new Uint8Array(100).fill(255)]), signal)).rejects.toThrow("geometria");
    await expect(readModel("glb", new Blob(["invalid"]), signal)).rejects.toThrow("geometria");
  });

  it("stops a stale selection before reading its companion", async () => {
    const read = vi.fn();
    const controller = new AbortController();
    controller.abort();
    await expect(readModel("gltf", new Blob([gltf("floor.bin")]), controller.signal, read)).rejects.toMatchObject({ name: "AbortError" });
    expect(read).not.toHaveBeenCalled();
  });
});
