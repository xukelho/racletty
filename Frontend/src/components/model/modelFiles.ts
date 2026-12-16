import { getProjectDocumentContent, type ProjectDocument } from "../../api/projects";

const formats = ["glb", "gltf", "obj", "stl", "ply"] as const;
export type ModelFormat = typeof formats[number];
export const modelFormat = (name: string) => {
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return name.includes(".") ? formats.find(format => format === extension) : undefined;
};

export class ModelError extends Error {}
export const maxModelBytes = 100 * 1024 * 1024;
export const modelSizeError = "O modelo e os seus recursos excedem os 100 MB disponíveis para pré-visualização.";
export type ReadCompanion = (fileName: string, signal: AbortSignal, remainingBytes: number) => Promise<Blob | null>;

// Resolve references only against the documents returned for this phase. Never fetch a URL from a model.
export function phaseFiles(projectId: string, documents: readonly ProjectDocument[]): ReadCompanion {
  return async (fileName, signal, remainingBytes) => {
    const matches = documents.filter(doc => doc.status === "Available" && doc.fileName === fileName);
    if (!matches.length) return null;
    if (matches.length > 1) throw new ModelError(`Há vários ficheiros «${fileName}» nesta fase. Use nomes únicos ou um GLB autónomo.`);
    if (matches[0].length > remainingBytes) throw new ModelError(modelSizeError);
    return getProjectDocumentContent(projectId, matches[0].id, signal);
  };
}
