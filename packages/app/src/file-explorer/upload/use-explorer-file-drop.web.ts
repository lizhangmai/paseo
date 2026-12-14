import { useCallback, useEffect, useRef, useState } from "react";
import type { View } from "react-native";
import { dropDirectoryFor, readDropRow, type DropRow } from "./drop-target";
import { readDroppedEntries } from "./read-dropped-entries";
import type { ExplorerFileDrop, ExplorerFileDropInput } from "./use-explorer-file-drop.types";

/** How long device files hover over a collapsed folder before it opens, as in VS Code. */
const AUTO_EXPAND_DELAY_MS = 500;

/**
 * Accepts files dragged from the device onto the Files pane. Only drags that carry files are
 * taken; dragging a tree row (a workspace file) over the pane is left alone.
 */
export function useExplorerFileDrop(input: ExplorerFileDropInput): ExplorerFileDrop {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [dropDirectory, setDropDirectory] = useState<string | null>(null);
  const latestInput = useRef(input);
  latestInput.current = input;

  const dropRef = useCallback((node: View | null) => {
    setElement(node as unknown as HTMLElement | null);
  }, []);

  useEffect(() => {
    if (!element || !input.enabled) {
      setDropDirectory(null);
      return;
    }
    const container = element;
    let expandTimer: ReturnType<typeof setTimeout> | null = null;
    let expandPath: string | null = null;

    function cancelExpand(): void {
      if (expandTimer !== null) clearTimeout(expandTimer);
      expandTimer = null;
      expandPath = null;
    }

    function scheduleExpand(row: DropRow | null): void {
      const path = row?.kind === "directory" ? row.path : null;
      if (path === expandPath) return;
      cancelExpand();
      if (path === null || latestInput.current.isDirectoryExpanded(path)) return;
      expandPath = path;
      expandTimer = setTimeout(() => {
        expandTimer = null;
        latestInput.current.expandDirectory(path);
      }, AUTO_EXPAND_DELAY_MS);
    }

    function clear(): void {
      cancelExpand();
      setDropDirectory(null);
    }

    function rowAt(target: EventTarget | null): DropRow | null {
      if (!(target instanceof Element)) return null;
      const rowElement = target.closest<HTMLElement>("[data-explorer-drop-path]");
      return rowElement && container.contains(rowElement) ? readDropRow(rowElement.dataset) : null;
    }

    function handleDragOver(event: DragEvent): void {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      const row = rowAt(event.target);
      setDropDirectory(dropDirectoryFor(row));
      scheduleExpand(row);
    }

    function handleDragLeave(event: DragEvent): void {
      const next = event.relatedTarget;
      if (next instanceof Node && container.contains(next)) return;
      clear();
    }

    function handleDrop(event: DragEvent): void {
      if (!carriesFiles(event) || !event.dataTransfer) return;
      event.preventDefault();
      event.stopPropagation();
      const targetDirectory = dropDirectoryFor(rowAt(event.target));
      clear();
      latestInput.current.onDrop(targetDirectory, readDroppedEntries(event.dataTransfer));
    }

    // A row the tree removes mid-drag never reports a leave; a drag seen anywhere else ends it.
    function handleDocumentDragOver(event: DragEvent): void {
      if (event.target instanceof Node && container.contains(event.target)) return;
      clear();
    }

    container.addEventListener("dragenter", handleDragOver);
    container.addEventListener("dragover", handleDragOver);
    container.addEventListener("dragleave", handleDragLeave);
    container.addEventListener("drop", handleDrop);
    document.addEventListener("dragover", handleDocumentDragOver);
    document.addEventListener("drop", clear);
    return () => {
      cancelExpand();
      container.removeEventListener("dragenter", handleDragOver);
      container.removeEventListener("dragover", handleDragOver);
      container.removeEventListener("dragleave", handleDragLeave);
      container.removeEventListener("drop", handleDrop);
      document.removeEventListener("dragover", handleDocumentDragOver);
      document.removeEventListener("drop", clear);
    };
  }, [element, input.enabled]);

  return { dropRef, dropDirectory };
}

function carriesFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes("Files");
}
