import type { DroppedEntry } from "./plan";

/**
 * Reads what was dropped, folders included, the way VS Code's browser upload walks
 * `webkitGetAsEntry()`. Call it inside the drop event: the browser empties the data transfer
 * once the event returns, so the entries are taken synchronously and read afterwards.
 */
export function readDroppedEntries(dataTransfer: DataTransfer): Promise<DroppedEntry[]> {
  const roots: DroppedRoot[] = [];
  for (const item of Array.from(dataTransfer.items)) {
    if (item.kind !== "file") continue;
    const entry = item.webkitGetAsEntry();
    // Files dragged out of another app or page can come without a file-system entry.
    const file = entry ? null : item.getAsFile();
    if (entry) roots.push({ entry });
    if (file) roots.push({ file });
  }
  return readRoots(roots);
}

type DroppedRoot = { entry: FileSystemEntry } | { file: File };

async function readRoots(roots: readonly DroppedRoot[]): Promise<DroppedEntry[]> {
  const entries: DroppedEntry[] = [];
  for (const root of roots) {
    if ("file" in root) {
      entries.push(fileEntry(root.file.name, root.file));
    } else {
      await collectEntry({ entry: root.entry, path: root.entry.name, entries });
    }
  }
  return entries;
}

function fileEntry(path: string, file: File): DroppedEntry {
  return {
    kind: "file",
    path,
    size: file.size,
    readChunk: async (start, end) => new Uint8Array(await file.slice(start, end).arrayBuffer()),
  };
}

async function collectEntry(input: {
  entry: FileSystemEntry;
  path: string;
  entries: DroppedEntry[];
}): Promise<void> {
  const { entry, path, entries } = input;
  if (isFileEntry(entry)) {
    const file = await new Promise<File>((resolve, reject) => entry.file(resolve, reject));
    entries.push(fileEntry(path, file));
    return;
  }
  if (!isDirectoryEntry(entry)) return;
  entries.push({ kind: "directory", path });
  for (const child of await readDirectory(entry)) {
    await collectEntry({ entry: child, path: `${path}/${child.name}`, entries });
  }
}

/** `readEntries` returns a batch per call; an empty batch means the folder is fully read. */
async function readDirectory(directory: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = directory.createReader();
  const children: FileSystemEntry[] = [];
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );
    if (batch.length === 0) return children;
    children.push(...batch);
  }
}

function isFileEntry(entry: FileSystemEntry): entry is FileSystemFileEntry {
  return entry.isFile;
}

function isDirectoryEntry(entry: FileSystemEntry): entry is FileSystemDirectoryEntry {
  return entry.isDirectory;
}
