import type { ExplorerFileDrop, ExplorerFileDropInput } from "./use-explorer-file-drop.types";

const NO_DROP: ExplorerFileDrop = { dropRef: undefined, dropDirectory: null };

/** Native apps have no file drag and drop. */
export function useExplorerFileDrop(_input: ExplorerFileDropInput): ExplorerFileDrop {
  return NO_DROP;
}
