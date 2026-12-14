import { parentExplorerPath } from "@/utils/explorer-paths";

/** The tree row under the pointer, as its `dataSet` names it. */
export interface DropRow {
  path: string;
  kind: "file" | "directory";
}

export function dropRowDataSet(row: DropRow): Record<string, string> {
  return { explorerDropPath: row.path, explorerDropKind: row.kind };
}

export function readDropRow(dataset: DOMStringMap): DropRow | null {
  const path = dataset.explorerDropPath;
  const kind = dataset.explorerDropKind;
  if (path === undefined || (kind !== "file" && kind !== "directory")) return null;
  return { path, kind };
}

/**
 * Where a drop lands, as in VS Code: on a folder, into it; on a file, beside it; anywhere else,
 * at the workspace root.
 */
export function dropDirectoryFor(row: DropRow | null): string {
  if (!row) return ".";
  return row.kind === "directory" ? row.path : parentExplorerPath(row.path);
}

/** Rows inside the folder a drop would land in light up together; the root lights the pane. */
export function isInDropDirectory(path: string, dropDirectory: string | null): boolean {
  if (dropDirectory === null || dropDirectory === ".") return false;
  return path === dropDirectory || path.startsWith(`${dropDirectory}/`);
}
