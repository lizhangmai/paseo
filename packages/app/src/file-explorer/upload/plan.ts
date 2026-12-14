import type { FileChunkReader } from "@getpaseo/client/internal/daemon-client-core";

/** A file or folder from the device, with its path relative to what was dropped. */
export type DroppedEntry =
  | { kind: "file"; path: string; size: number; readChunk: FileChunkReader }
  | { kind: "directory"; path: string };

export interface UploadItem {
  /** Workspace-relative destination. */
  destination: string;
  entry: DroppedEntry;
  overwrite: boolean;
}

export interface UploadPlan {
  /** Dropped top-level names that already exist in the target folder, in drop order. */
  conflicts: string[];
  items: UploadItem[];
}

export type ConflictDecision = "replace" | "skip";

/**
 * Maps dropped entries onto the target folder. Folders that hold files are created by their
 * files' uploads, so only empty folders become items of their own.
 */
export function planUpload(input: {
  targetDirectory: string;
  entries: readonly DroppedEntry[];
  existingNames: ReadonlySet<string>;
}): UploadPlan {
  const { targetDirectory, entries, existingNames } = input;
  const filledDirectories = new Set<string>();
  for (const entry of entries) {
    for (const ancestor of ancestorsOf(entry.path)) filledDirectories.add(ancestor);
  }

  const conflicts: string[] = [];
  const items: UploadItem[] = [];
  for (const entry of entries) {
    const topLevelName = topLevelNameOf(entry.path);
    if (entry.path === topLevelName && existingNames.has(topLevelName)) {
      conflicts.push(topLevelName);
    }
    if (entry.kind === "directory" && filledDirectories.has(entry.path)) continue;
    items.push({
      destination: joinExplorerPath(targetDirectory, entry.path),
      entry,
      overwrite: false,
    });
  }
  return { conflicts, items };
}

/**
 * Applies the user's answer to the conflicts: replacing overwrites same-named files inside a
 * conflicting entry and merges its folders, skipping leaves that entry out.
 */
export function resolveConflicts(plan: UploadPlan, decision: ConflictDecision): UploadItem[] {
  const conflicting = new Set(plan.conflicts);
  const items: UploadItem[] = [];
  for (const item of plan.items) {
    const isConflicting = conflicting.has(topLevelNameOf(item.entry.path));
    if (!isConflicting) {
      items.push(item);
    } else if (decision === "replace") {
      items.push({ ...item, overwrite: true });
    }
  }
  return items;
}

export function joinExplorerPath(directory: string, relativePath: string): string {
  return directory === "." ? relativePath : `${directory}/${relativePath}`;
}

function topLevelNameOf(path: string): string {
  const separatorIndex = path.indexOf("/");
  return separatorIndex === -1 ? path : path.slice(0, separatorIndex);
}

function ancestorsOf(path: string): string[] {
  const ancestors: string[] = [];
  let separatorIndex = path.indexOf("/");
  while (separatorIndex !== -1) {
    ancestors.push(path.slice(0, separatorIndex));
    separatorIndex = path.indexOf("/", separatorIndex + 1);
  }
  return ancestors;
}
