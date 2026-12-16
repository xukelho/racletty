import { useEffect, useRef, useState } from "react";
import { Axis3d, Box, BoxSelect, Cuboid, Layers, LoaderCircle, RotateCcw, Scan, ZoomIn, ZoomOut } from "lucide-react";
import type { ModelFormat, ReadCompanion } from "./modelFiles";
import type { ModelView } from "./modelView";
import "./model.css";

type Props = { format: ModelFormat; content: Blob; fileName: string; readCompanion?: ReadCompanion };

export function ModelPreview({ format, content, fileName, readCompanion }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef<ModelView | null>(null);
  const [base, setBase] = useState(0);
  const [height, setHeight] = useState<number | null>(null);
  const [zUp, setZUp] = useState(false);
  const [cut, setCut] = useState<number | null>(null);
  const [layers, setLayers] = useState<ModelView["layers"]>([]);
  const [layersOpen, setLayersOpen] = useState(false);
  const [hidden, setHidden] = useState(new Set<string>());
  const [error, setError] = useState("");
  const [warning, setWarning] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const element = canvas.current!;
    setError("");
    setWarning("");
    setHeight(null);
    setZUp(false);
    setCut(null);
    setLayersOpen(false);
    setHidden(new Set());
    function contextLost() {
      if (!signal.aborted) setError("A ligação à placa gráfica foi interrompida. Volte a abrir o modelo.");
    }
    element.addEventListener("webglcontextlost", contextLost);
    async function open() {
      const { openModel } = await import("./modelView");
      if (signal.aborted) return;
      const result = await openModel(element, format, content, signal, readCompanion);
      if (signal.aborted) {
        result.view.dispose();
        return;
      }
      view.current = result.view;
      setBase(result.view.base);
      setHeight(result.view.height);
      setLayers(result.view.layers);
      setWarning(result.warning);
    }
    open().catch(caught => {
      if (!signal.aborted) setError(caught instanceof Error ? caught.message : "Não foi possível ler o modelo 3D.");
    });
    return () => {
      controller.abort();
      element.removeEventListener("webglcontextlost", contextLost);
      view.current?.dispose();
      view.current = null;
    };
  }, [format, content, readCompanion, retry]);

  function changeCut(value: number | null) {
    setCut(value);
    view.current?.cut(value === null ? null : value / 100);
  }

  function changeAxis() {
    if (!view.current) return;
    setHeight(view.current.setZUp(!zUp));
    setZUp(!zUp);
    changeCut(null);
  }

  function hideLayers(next: Set<string>) {
    setHidden(next);
    view.current?.hideLayers(next);
  }

  function reset() {
    setLayersOpen(false);
    hideLayers(new Set());
    changeCut(null);
    view.current?.fit();
  }

  const metric = format === "glb" || format === "gltf";
  // For architectural models the coordinate origin can be above basements or stairs.
  const reference = height ? (1.65 - base) / height * 100 : 0;
  const initialCut = metric && reference > 5 && reference < 95 ? reference : 65;
  const level = cut !== null && height !== null && metric
    ? (base + height * cut / 100).toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: height < 1 ? 4 : 2 }) + " m"
    : cut + "%";
  return <div className="model-preview" onKeyDown={event => { if (event.key === "Escape") setLayersOpen(false); }}>
    <canvas key={retry} ref={canvas} role="img" aria-label={`Modelo 3D de ${fileName}`} onPointerDown={() => setLayersOpen(false)} />
    {error ? <div className="project-document-viewer__state is-error" role="alert">
      <Box size={46} /><strong>Não foi possível apresentar este modelo 3D.</strong><span>{error}</span>
      <button type="button" onClick={() => setRetry(value => value + 1)}><RotateCcw size={16} />Tentar novamente</button>
    </div> : height === null ? <div className="project-document-viewer__state" role="status">
      <LoaderCircle size={42} /><strong>A preparar modelo 3D…</strong>
    </div> : <>
      <div className="model-preview__bar" role="group" aria-label="Vistas do modelo">
        <button type="button" title="Repor a vista 3D" onClick={() => view.current?.fit()}><Cuboid size={16} />3D</button>
        <button type="button" onClick={() => view.current?.fit(true)}><Scan size={16} />De cima</button>
        {height > 0 && <button type="button" aria-pressed={cut !== null} onClick={() => changeCut(cut === null ? initialCut : null)}><BoxSelect size={16} />Corte</button>}
        {!metric && <button type="button" title="Mudar o eixo vertical" aria-label="Mudar o eixo vertical" onClick={changeAxis}><Axis3d size={16} />{zUp ? "Z" : "Y"}</button>}
        {layers.length > 0 && <button type="button" aria-expanded={layersOpen} onClick={() => setLayersOpen(!layersOpen)}>
          <Layers size={16} />Camadas{hidden.size > 0 && ` ${layers.length - hidden.size}/${layers.length}`}
        </button>}
      </div>
      {layersOpen && <div className="model-preview__layers" role="group" aria-label="Camadas visíveis">
        {layers.map(({ name, example }) => <label key={name}>
          <input type="checkbox" checked={!hidden.has(name)} aria-label={name} onChange={event => {
            const next = new Set(hidden);
            if (event.currentTarget.checked) next.delete(name);
            else next.add(name);
            hideLayers(next);
          }} />
          <span>{name}{example && <small>{example}</small>}</span>
        </label>)}
      </div>}
      <div className="project-document-viewer__controls" role="group" aria-label="Controlos do modelo">
        <button type="button" aria-label="Repor vista 3D" title="Repor vista 3D" onClick={reset}><RotateCcw size={17} /></button>
        <button type="button" aria-label="Aumentar zoom" onClick={() => view.current?.zoom(1.25)}><ZoomIn size={18} /></button>
        <button type="button" aria-label="Diminuir zoom" onClick={() => view.current?.zoom(.8)}><ZoomOut size={18} /></button>
      </div>
      {cut !== null && <label className="model-preview__cut">
        <span>{metric ? "Cota Y" : "Altura"}</span><input type="range" min={0} max={100} step={.1} value={cut} aria-label={metric ? "Cota Y do corte" : "Altura do corte a partir da base"} aria-valuetext={level} onChange={event => changeCut(event.currentTarget.valueAsNumber)} />
        <output>{level}</output>
      </label>}
      {warning && <span className="model-preview__warning" role="status">{warning}</span>}
    </>}
  </div>;
}
