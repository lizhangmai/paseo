import type { RefCallback } from "react";
import type { View } from "react-native";
import type { DroppedEntry } from "./plan";

export interface ExplorerFileDropInput {
  enabled: boolean;
  isDirectoryExpanded: (path: string) => boolean;
  /** Called after files hover over a collapsed folder long enough to open it. */
  expandDirectory: (path: string) => void;
  /** `entries` settles once every dropped folder has been read. */
  onDrop: (targetDirectory: string, entries: Promise<DroppedEntry[]>) => void;
}

export interface ExplorerFileDrop {
  dropRef: RefCallback<View> | undefined;
  /** The folder a drop would land in while device files are dragged over the pane. */
  dropDirectory: string | null;
}
