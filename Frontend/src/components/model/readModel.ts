import {
  Box3, DoubleSide, LoadingManager, Mesh, MeshStandardMaterial, Points, PointsMaterial, SkinnedMesh, Texture,
  type BufferGeometry, type Material, type Object3D,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MTLLoader } from "three/addons/loaders/MTLLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { PLYLoader } from "three/addons/loaders/PLYLoader.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { maxModelBytes, ModelError, modelSizeError, type ModelFormat, type ReadCompanion } from "./modelFiles";

const decoder = new TextDecoder();
const imageFile = /\.(png|jpe?g|webp|avif)$/i;
const embedded = /^data:(?:application\/(?:octet-stream|gltf-buffer)|image\/(?:png|jpe?g|webp|avif));base64,/i;
const invalid = "O ficheiro está incompleto ou não contém geometria 3D válida.";
const external = "O modelo contém referências externas. Inclua os recursos na mesma fase ou exporte um GLB autónomo.";

type Resource = { uri?: string };
type GltfResources = { buffers?: Resource[]; images?: Resource[] };

function resources(bytes: number, signal: AbortSignal, read?: ReadCompanion) {
  const manager = new LoadingManager();
  const urls = new Map<string, string>();
  let warning = "";
  let count = 0;

  async function companion(uri: string, allowed: RegExp) {
    // The project document list is flat, even when the exporter used a textures/ directory.
    const path = decodeURIComponent(uri).replaceAll("\\", "/");
    const name = path.split("/").at(-1)!;
    if (/^\/|[:?#\u0000-\u001f]/.test(path) || path.split("/").includes("..") || !allowed.test(name))
      throw new ModelError(external);
    if (++count > 128) throw new ModelError("O modelo referencia mais de 128 ficheiros.");
    signal.throwIfAborted();
    const file = await read?.(name, signal, maxModelBytes - bytes).catch(error => {
      if (signal.aborted || error instanceof ModelError) throw error;
      throw new ModelError(`Não foi possível ler o recurso «${name}» nesta fase.`);
    });
    signal.throwIfAborted();
    if (!file) return null;
    bytes += file.size;
    if (bytes > maxModelBytes) throw new ModelError(modelSizeError);
    return file;
  }

  async function prepare(uri: string | undefined, image: boolean) {
    if (!uri || embedded.test(uri) || urls.has(uri)) return true;
    if (typeof uri !== "string") throw new ModelError(invalid);
    const blob = await companion(uri, image ? imageFile : /\.bin$/i);
    if (!blob) {
      if (!image) throw new ModelError(`Falta o recurso «${uri}». Adicione-o à mesma fase ou exporte um GLB autónomo.`);
      warning = "Algumas texturas não estão disponíveis nesta fase.";
      return false;
    }
    urls.set(uri, URL.createObjectURL(blob));
    return true;
  }

  // Reject arbitrary URLs even when a loader encounters a reference outside the manifest.
  manager.setURLModifier(uri => {
    const local = urls.get(uri);
    if (local) return local;
    // GLTFLoader creates its own object URLs for images embedded in binary buffer views.
    if (embedded.test(uri) || uri.startsWith("blob:")) return uri;
    throw new ModelError(external);
  });
  manager.onError = () => { warning = "Não foi possível carregar todos os recursos do modelo."; };

  async function gltf(buffer: ArrayBuffer) {
    const loader = new GLTFLoader(manager);
    loader.register(parser => ({
      name: "RaclettyProjectResources",
      async beforeRoot() {
        const { buffers = [], images = [] }: GltfResources = parser.json;
        for (const resource of buffers) await prepare(resource.uri, false);
        for (const resource of images) await prepare(resource.uri, true);
      },
    }));
    return (await loader.parseAsync(buffer, "")).scene;
  }

  async function obj(source: string) {
    const loader = new OBJLoader(manager);
    const library = /^\s*mtllib[ \t]+(.+)$/im.exec(source)?.[1].trim();
    if (!library) return loader.parse(source);
    const file = await companion(library, /\.mtl$/i);
    if (!file) {
      warning = "A biblioteca de materiais não está disponível nesta fase.";
      return loader.parse(source);
    }
    const materials = new MTLLoader(manager).parse(await file.text(), "");
    for (const info of Object.values(materials.materialsInfo)) {
      for (const [key, value] of Object.entries(info)) {
        if (typeof value !== "string" || !/^(?:map_|norm$|bump$|disp$)/i.test(key)) continue;
        const { url } = materials.getTextureParams(value, {});
        if (!await prepare(url, true)) Reflect.deleteProperty(info, key);
      }
    }
    // OBJLoader returns before TextureLoader finishes reading the temporary object URLs.
    const done = new Promise<void>(resolve => { manager.onLoad = resolve; });
    manager.itemStart("obj");
    const result = loader.setMaterials(materials).parse(source);
    manager.itemEnd("obj");
    await done;
    return result;
  }

  return { gltf, obj, warning: () => warning, dispose: () => urls.forEach(url => URL.revokeObjectURL(url)) };
}

function geometryModel(format: "stl" | "ply", buffer: ArrayBuffer) {
  const header = decoder.decode(buffer.slice(0, format === "stl" ? 9 : 65536)).split("end_header", 1)[0];
  if (format === "stl") {
    // Validate the declared face count before the binary reader allocates geometry.
    if (buffer.byteLength < 84 || (!header.includes("solid") &&
      84 + new DataView(buffer).getUint32(80, true) * 50 !== buffer.byteLength)) throw new ModelError(invalid);
  } else if (!/^ply\s/.test(header) || !/^element\s+vertex\s+[1-9]\d*/m.test(header) ||
    Array.from(header.matchAll(/^element\s+\S+\s+(\d+)/gm)).some(match => Number(match[1]) > buffer.byteLength)) {
    throw new ModelError(invalid);
  }
  const geometry = format === "stl" ? new STLLoader().parse(buffer) : new PLYLoader().parse(buffer);
  const vertexColors = geometry.hasAttribute("color");
  if (format === "ply" && !/^element\s+face\s+[1-9]\d*/m.test(header)) {
    return new Points(geometry, new PointsMaterial({ size: 2, sizeAttenuation: false, vertexColors, color: vertexColors ? 0xffffff : 0x478978 }));
  }
  if (!geometry.hasAttribute("normal")) geometry.computeVertexNormals();
  return new Mesh(geometry, new MeshStandardMaterial({ color: vertexColors ? 0xffffff : 0xd7d8d0, vertexColors, side: DoubleSide }));
}

export async function readModel(format: ModelFormat, content: Blob, signal: AbortSignal, read?: ReadCompanion) {
  signal.throwIfAborted();
  if (!content.size) throw new ModelError(invalid);
  if (content.size > maxModelBytes) throw new ModelError(modelSizeError);
  const files = resources(content.size, signal, read);
  let root: Object3D | undefined;
  try {
    const buffer = await content.arrayBuffer();
    signal.throwIfAborted();
    if (format === "glb" || format === "gltf") root = await files.gltf(buffer);
    else if (format === "obj") root = await files.obj(decoder.decode(buffer));
    else root = geometryModel(format, buffer);
    signal.throwIfAborted();
    const bounds = new Box3().setFromObject(root);
    if (bounds.isEmpty() || ![...bounds.min, ...bounds.max].every(Number.isFinite)) throw new ModelError(invalid);
    return { root, warning: files.warning() };
  } catch (error) {
    if (root) disposeModel(root);
    if (signal.aborted || error instanceof ModelError) throw error;
    if (error instanceof Error && /DRACOLoader|KTX2Loader|MeshoptDecoder/i.test(error.message))
      throw new ModelError("Este modelo utiliza compressão não suportada. Exporte uma cópia sem compressão.");
    throw new ModelError(invalid);
  } finally {
    files.dispose();
  }
}

export function disposeModel(root: Object3D) {
  const geometries = new Set<BufferGeometry>();
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  root.traverse(object => {
    if ("geometry" in object && "material" in object) {
      const mesh = object as Mesh;
      geometries.add(mesh.geometry);
      for (const material of [mesh.material].flat()) materials.add(material);
      if (mesh instanceof SkinnedMesh) mesh.skeleton.dispose();
    }
  });
  materials.forEach(material => {
    for (const value of Object.values(material)) if (value instanceof Texture) textures.add(value);
    material.dispose();
  });
  textures.forEach(texture => { texture.image?.close?.(); texture.dispose(); });
  geometries.forEach(geometry => geometry.dispose());
}
