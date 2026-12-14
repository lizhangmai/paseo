import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { useSessionStore } from "@/stores/session-store";
import { useToast } from "@/contexts/toast-context";
import { confirmDialog } from "@/utils/confirm-dialog";
import {
  DIRECTORY_LISTING_INVALIDATED,
  type DirectoryListingResult,
} from "@/file-explorer/directory-listings";
import { planUpload, resolveConflicts, type ConflictDecision, type DroppedEntry } from "./plan";
import { runUpload } from "./run";
import { useExplorerUploadStore } from "./store";

interface UseExplorerUploadInput {
  serverId: string;
  workspaceRoot: string;
  stateKey: string | null;
  listDirectory: (path: string) => Promise<DirectoryListingResult>;
  /** Re-lists the open folders once an upload ends, as the Refresh button does. */
  refreshDirectories: () => Promise<unknown>;
  /** Shows what landed: the uploaded file opens, several entries select the first. */
  revealUploaded: (outcome: { uploadedPaths: string[]; singleFile: boolean }) => void;
}

/**
 * Uploads dropped device files into a workspace folder, VS Code style: ask once about names
 * that already exist, then stream every file with progress and a cancel in the Files pane.
 */
export function useExplorerUpload({
  serverId,
  workspaceRoot,
  stateKey,
  listDirectory,
  refreshDirectories,
  revealUploaded,
}: UseExplorerUploadInput): (targetDirectory: string, entries: Promise<DroppedEntry[]>) => void {
  const { t } = useTranslation();
  const toast = useToast();
  const setUpload = useExplorerUploadStore((state) => state.setUpload);

  const upload = useCallback(
    async (targetDirectory: string, droppedEntries: Promise<DroppedEntry[]>) => {
      if (!stateKey) return;
      const uploader = resolveUploader(serverId, stateKey);
      if (uploader.status === "blocked") {
        toast.error(t(uploader.reasonKey));
        return;
      }
      const { client } = uploader;

      let entries: DroppedEntry[];
      try {
        entries = await droppedEntries;
      } catch {
        toast.error(t("workspace.fileExplorer.upload.readFailed"));
        return;
      }
      if (entries.length === 0) return;

      const existingNames = namesIn(await listDirectory(targetDirectory));
      const plan = planUpload({ targetDirectory, entries, existingNames });
      const decision: ConflictDecision =
        plan.conflicts.length > 0 ? await askAboutConflicts(t, plan.conflicts) : "replace";
      const items = resolveConflicts(plan, decision);
      if (items.length === 0) return;

      const controller = new AbortController();
      const cancel = () => controller.abort();
      const outcome = await runUpload({
        uploadEntry: (input) => client.uploadFileEntry(input),
        cwd: workspaceRoot,
        items,
        signal: controller.signal,
        onProgress: (progress) => setUpload(stateKey, { status: "uploading", progress, cancel }),
      });
      await refreshDirectories();

      if (outcome.failures.length > 0) {
        setUpload(stateKey, {
          status: "failed",
          failures: outcome.failures,
          totalItems: items.length,
        });
      } else {
        setUpload(stateKey, null);
      }
      if (outcome.uploadedPaths.length > 0 && !outcome.cancelled) {
        const topLevelPaths = topLevelUploads(targetDirectory, outcome.uploadedPaths);
        const singleFile = items.length === 1 && items[0].entry.kind === "file";
        revealUploaded({ uploadedPaths: topLevelPaths, singleFile });
      }
    },
    [
      listDirectory,
      refreshDirectories,
      revealUploaded,
      serverId,
      setUpload,
      stateKey,
      t,
      toast,
      workspaceRoot,
    ],
  );

  return useCallback(
    (targetDirectory: string, entries: Promise<DroppedEntry[]>) => {
      void upload(targetDirectory, entries);
    },
    [upload],
  );
}

type Uploader =
  | { status: "ready"; client: DaemonClient }
  | { status: "blocked"; reasonKey: string };

/** Whether this host can take an upload into the workspace now, and through which client. */
function resolveUploader(serverId: string, stateKey: string): Uploader {
  if (useExplorerUploadStore.getState().uploads[stateKey]?.status === "uploading") {
    return { status: "blocked", reasonKey: "workspace.fileExplorer.upload.alreadyUploading" };
  }
  const session = useSessionStore.getState().sessions[serverId];
  if (!session?.client) {
    return { status: "blocked", reasonKey: "workspace.terminal.hostDisconnected" };
  }
  // COMPAT(fsEntryUpload): added in v0.22.0, remove gate after 2027-06-14.
  if (session.serverInfo?.features?.fsEntryUpload !== true) {
    return { status: "blocked", reasonKey: "workspace.fileExplorer.upload.updateHost" };
  }
  return { status: "ready", client: session.client };
}

function namesIn(listing: DirectoryListingResult): Set<string> {
  if (!listing || listing === DIRECTORY_LISTING_INVALIDATED) return new Set();
  return new Set(listing.entries.map((entry) => entry.name));
}

async function askAboutConflicts(t: TFunction, names: string[]): Promise<ConflictDecision> {
  const question =
    names.length === 1
      ? t("workspace.fileExplorer.upload.conflict.messageOne", { name: names[0] })
      : t("workspace.fileExplorer.upload.conflict.messageMany", {
          total: names.length,
          names: names.join("\n"),
        });
  const replace = await confirmDialog({
    title: t("workspace.fileExplorer.upload.conflict.title"),
    message: `${question}\n\n${t("workspace.fileExplorer.upload.conflict.detail")}`,
    confirmLabel: t("workspace.fileExplorer.upload.conflict.replace"),
    cancelLabel: t("workspace.fileExplorer.upload.conflict.skip"),
    destructive: true,
  });
  return replace ? "replace" : "skip";
}

/** The uploaded entries directly inside the target, in upload order and without repeats. */
function topLevelUploads(targetDirectory: string, uploadedPaths: readonly string[]): string[] {
  const prefix = targetDirectory === "." ? "" : `${targetDirectory}/`;
  const topLevel = new Set<string>();
  for (const path of uploadedPaths) {
    const name = path.slice(prefix.length).split("/")[0];
    topLevel.add(`${prefix}${name}`);
  }
  return Array.from(topLevel);
}
