import {
  BackSide, Box3, DecrementWrapStencilOp, DirectionalLight, DoubleSide, FrontSide, Group,
  HemisphereLight, IncrementWrapStencilOp, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, NotEqualStencilFunc, OrthographicCamera,
  PCFSoftShadowMap, Plane, PlaneGeometry, Scene, Vector3, WebGLRenderer, type Object3D,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { disposeModel, readModel } from "./readModel";
import type { ModelFormat, ReadCompanion } from "./modelFiles";

export type ModelView = ReturnType<typeof createView>;

export async function openModel(canvas: HTMLCanvasElement, format: ModelFormat, content: Blob, signal: AbortSignal, read?: ReadCompanion) {
  const { root, warning } = await readModel(format, content, signal, read);
  try {
    signal.throwIfAborted();
    return { view: createView(canvas, root), warning };
  } catch (error) {
    disposeModel(root);
    throw error;
  }
}

// A stencil counts the front and back faces below the cut. Only closed solids need a cap.
function sectionPlane() {
  const cap = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({
    color: 0xe7d9bd, side: DoubleSide, stencilWrite: true, stencilFunc: NotEqualStencilFunc,
  }));
  cap.rotation.x = -Math.PI / 2;
  const mask = new MeshBasicMaterial({ depthWrite: false, depthTest: false, colorWrite: false, stencilWrite: true });
  const scene = new Scene();
  scene.add(cap);
  return {
    render(renderer: WebGLRenderer, model: Scene, camera: OrthographicCamera, size: number, height: number) {
      camera.layers.set(1);
      model.overrideMaterial = mask;
      mask.side = BackSide;
      mask.stencilZPass = IncrementWrapStencilOp;
      renderer.render(model, camera);
      mask.side = FrontSide;
      mask.stencilZPass = DecrementWrapStencilOp;
      renderer.render(model, camera);
      model.overrideMaterial = null;
      camera.layers.set(0);
      renderer.clippingPlanes = [];
      cap.position.y = height;
      cap.scale.setScalar(size);
      renderer.render(scene, camera);
    },
    dispose() { cap.geometry.dispose(); cap.material.dispose(); mask.dispose(); },
  };
}

function createView(canvas: HTMLCanvasElement, root: Object3D) {
  const context = typeof WebGL2RenderingContext === "undefined" ? null : canvas.getContext("webgl2", { antialias: true, alpha: true, stencil: true });
  if (!context) throw new Error("A visualização 3D requer WebGL 2. Ative a aceleração gráfica ou utilize outro navegador.");
  const stencil = context.getContextAttributes()?.stencil;
  const renderer = new WebGLRenderer({ canvas, context, alpha: true, antialias: true, stencil: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.autoClear = false;

  const scene = new Scene();
  const pivot = new Group();
  const bounds = new Box3().setFromObject(root);
  const center = bounds.getCenter(new Vector3());
  const extent = bounds.getSize(new Vector3());
  const diameter = extent.length() || 1;
  // Rotate a wrapper, keeping the source node transforms and native units intact.
  const centered = new Group();
  centered.position.copy(center).negate();
  centered.add(root);
  pivot.add(centered);
  scene.add(pivot);

  let triangles = 0;
  const layers = new Map<string, Object3D[]>();
  root.traverse(object => {
    const layer = object.userData.layer;
    if (typeof layer === "string" && layer.trim() && object.visible) {
      if (!layers.has(layer)) layers.set(layer, []);
      layers.get(layer)!.push(object);
    }
    if (!(object instanceof Mesh)) return;
    if ([object.material].flat().every(material => !material.transparent)) {
      object.layers.enable(1);
      object.castShadow = true;
    }
    object.receiveShadow = true;
    const instances = object instanceof InstancedMesh ? object.count : 1;
    triangles += instances * (object.geometry.index?.count ?? object.geometry.attributes.position?.count ?? 0) / 3;
  });
  const sun = new DirectionalLight(0xfff6e5, 1.5);
  sun.position.set(-.42, 1, .53).multiplyScalar(diameter);
  const fill = new DirectionalLight(0xe4f0ff, .72);
  fill.position.set(.9, 1, -.8);
  scene.add(new HemisphereLight(0xfffefe, 0xedece6, 1.85), sun, fill);
  sun.castShadow = renderer.shadowMap.enabled = triangles < 500_000;
  sun.shadow.mapSize.set(1024, 1024);
  const half = diameter / 2;
  Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: .001 * diameter, far: 3 * diameter });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.normalBias = .0008 * diameter;
  renderer.shadowMap.type = PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;

  const camera = new OrthographicCamera(-1, 1, 1, -1, .001 * diameter, 10 * diameter);
  const controls = new OrbitControls(camera, canvas);
  controls.minPolarAngle = .0001;
  controls.maxPolarAngle = Math.PI - .0001;
  controls.minZoom = .1;
  controls.maxZoom = 80;
  controls.zoomToCursor = true;
  const section = sectionPlane();
  const plane = new Plane(new Vector3(0, -1, 0));
  let cutting = false;
  let frame = 0;

  function draw() {
    frame = 0;
    renderer.clear();
    renderer.clippingPlanes = cutting ? [plane] : [];
    renderer.render(scene, camera);
    if (cutting && triangles && stencil)
      section.render(renderer, scene, camera, diameter, plane.constant);
  }

  function invalidate() {
    if (!frame) frame = requestAnimationFrame(draw);
  }

  function viewSize() {
    const { clientWidth, clientHeight } = canvas;
    return { width: Math.max(clientWidth, 1), height: Math.max(clientHeight, 1) };
  }

  function resize(recenter = false) {
    const { width, height } = viewSize();
    renderer.setSize(width, height, false);
    const aspect = width / height;
    const projected = new Box3();
    const box = new Box3();
    const transform = new Matrix4();
    camera.updateMatrixWorld();
    pivot.updateMatrixWorld();
    pivot.traverseVisible(object => {
      if (!("geometry" in object)) return;
      const shape = object instanceof InstancedMesh ? object : (object as Mesh).geometry;
      if (!shape.boundingBox) shape.computeBoundingBox();
      if (shape.boundingBox) {
        transform.multiplyMatrices(camera.matrixWorldInverse, object.matrixWorld);
        box.copy(shape.boundingBox).applyMatrix4(transform);
        projected.union(box);
      }
    });
    if (recenter && !projected.isEmpty()) {
      // The centre of an asymmetric model's silhouette varies with the viewing angle.
      const offset = projected.getCenter(new Vector3()).setZ(0).applyQuaternion(camera.quaternion);
      camera.position.add(offset);
      controls.target.add(offset);
      controls.update();
    }
    const dimensions = projected.getSize(new Vector3());
    const usableHeight = Math.max(height - 120, height * .65);
    const h = Math.max(dimensions.y * height / usableHeight, dimensions.x * 1.14 / aspect, diameter * .02) / 2;
    camera.top = h;
    camera.bottom = -h;
    camera.right = h * aspect;
    camera.left = -camera.right;
    camera.updateProjectionMatrix();
    invalidate();
  }

  function fit(top = false) {
    const position = top ? new Vector3(0, 1, .0001) : new Vector3(-.34, 1.48, 1);
    camera.position.copy(position.normalize().multiplyScalar(diameter * 2));
    controls.target.set(0, 0, 0);
    camera.zoom = 1;
    controls.update();
    resize(true);
  }

  function cut(fraction: number | null) {
    cutting = fraction !== null;
    const height = pivot.rotation.x ? extent.z : extent.y;
    plane.constant = height * ((fraction ?? 1) - .5);
    renderer.shadowMap.needsUpdate = true;
    invalidate();
  }

  controls.addEventListener("change", invalidate);
  const observer = new ResizeObserver(() => resize());
  observer.observe(canvas);
  fit();
  return {
    fit, cut,
    layers: Array.from(layers, ([name, objects]) => {
      const example = objects[0].userData.name;
      return { name, example: typeof example === "string" ? example : "" };
    }),
    hideLayers(hidden: ReadonlySet<string>) {
      layers.forEach((objects, name) => {
        for (const object of objects) object.visible = !hidden.has(name);
      });
      renderer.shadowMap.needsUpdate = true;
      invalidate();
    },
    height: extent.y,
    base: bounds.min.y,
    setZUp(enabled: boolean) {
      pivot.rotation.x = enabled ? -Math.PI / 2 : 0;
      renderer.shadowMap.needsUpdate = true;
      fit();
      return enabled ? extent.z : extent.y;
    },
    zoom(factor: number) {
      camera.zoom = Math.max(controls.minZoom, Math.min(controls.maxZoom, camera.zoom * factor));
      camera.updateProjectionMatrix();
      invalidate();
    },
    dispose() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      controls.dispose();
      section.dispose();
      sun.shadow.dispose();
      disposeModel(root);
      renderer.dispose();
      if (!canvas.isConnected) renderer.forceContextLoss();
    },
  };
}
