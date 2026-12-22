import * as DocumentPicker from "expo-document-picker";
import { File as ExpoFile } from "expo-file-system";
import { isWeb } from "@/constants/platform";
import type { DroppedEntry } from "./plan";

export type ExplorerUploadPickMode = "files" | "folder";

/** Opens the client-side picker and adapts its result to the same entries used by drag/drop. */
export async function pickUploadEntries(
  mode: ExplorerUploadPickMode,
): Promise<DroppedEntry[] | null> {
  if (isWeb) {
    return pickWebEntries(mode);
  }
  if (mode === "folder") {
    return null;
  }
  return pickNativeFiles();
}

function pickWebEntries(mode: ExplorerUploadPickMode): Promise<DroppedEntry[] | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    if (mode === "folder") {
      input.setAttribute("webkitdirectory", "");
      input.setAttribute("directory", "");
    }
    input.style.display = "none";

    const finish = (entries: DroppedEntry[] | null) => {
      input.remove();
      resolve(entries);
    };
    input.addEventListener("change", () => {
      const files = Array.from(input.files ?? []);
      finish(files.length === 0 ? null : files.map(webFileEntry));
    });
    input.addEventListener("cancel", () => finish(null));
    document.body.appendChild(input);
    input.click();
  });
}

function webFileEntry(file: globalThis.File): DroppedEntry {
  const relativePath = (file as globalThis.File & { webkitRelativePath?: string })
    .webkitRelativePath;
  return {
    kind: "file",
    path: relativePath || file.name,
    size: file.size,
    readChunk: async (start, end) => new Uint8Array(await file.slice(start, end).arrayBuffer()),
  };
}

async function pickNativeFiles(): Promise<DroppedEntry[] | null> {
  const result = await DocumentPicker.getDocumentAsync({
    multiple: true,
    copyToCacheDirectory: true,
  });
  if (result.canceled || result.assets.length === 0) return null;
  return result.assets.map((asset) => {
    const file = new ExpoFile(asset.uri);
    const bytes = file.bytes();
    return {
      kind: "file" as const,
      path: asset.name,
      size: asset.size ?? 0,
      readChunk: async (start: number, end: number) =>
        new Uint8Array((await bytes).slice(start, end)),
    };
  });
}
