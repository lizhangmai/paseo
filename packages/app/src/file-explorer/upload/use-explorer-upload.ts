import { useCallback, useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { i18n } from "@/i18n/i18next";
import { useSessionStore } from "@/stores/session-store";
import { useToast } from "@/contexts/toast-context";
import { confirmDialog } from "@/utils/confirm-dialog";
import {
  DIRECTORY_LISTING_INVALIDATED,
  type DirectoryListingResult,
} from "@/file-explorer/directory-listings";
import { planUpload, resolveConflicts, type ConflictDecision, type DroppedEntry } from "./plan";
import {
  WorkspaceUploadQueue,
  type UploadEntry,
  type UploadQueueStatus,
  type UploadRunResult,
} from "./queue";
import { uploadSlotsForHost } from "./slots";
import { useExplorerUploadStore, type ExplorerUploadStatus } from "./store";

interface UseExplorerUploadInput {
  serverId: string;
  workspaceRoot: string;
  stateKey: string | null;
  listDirectory: (path: string) => Promise<DirectoryListingResult>;
  /** Re-lists the open folders once uploads settle, as the Refresh button does. */
  refreshDirectories: () => Promise<unknown>;
  /** Shows what landed: the uploaded file opens, several entries select the first. */
  revealUploaded: (outcome: { uploadedPaths: string[]; singleFile: boolean }) => void;
}

/**
 * Uploads dropped device files into a workspace folder, VS Code style: ask once about names
 * that already exist, then stream every file with progress and a cancel in the Files pane. A
 * drop made while others upload joins them.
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

  const showSettledUploads = useCallback(
    async ({ batches, cancelled }: UploadRunResult) => {
      await refreshDirectories();
      if (cancelled) return;
      const landed = batches.filter((batch) => batch.uploadedPaths.length > 0);
      const last = landed.at(-1);
      if (!last) return;
      revealUploaded({
        uploadedPaths: topLevelUploads(last.targetDirectory, last.uploadedPaths),
        singleFile: batches.length === 1 && last.singleFile,
      });
    },
    [refreshDirectories, revealUploaded],
  );

  useEffect(() => {
    if (!stateKey) return;
    settledHandlers.set(stateKey, showSettledUploads);
    return () => {
      if (settledHandlers.get(stateKey) === showSettledUploads) settledHandlers.delete(stateKey);
    };
  }, [showSettledUploads, stateKey]);

  return useCallback(
    (targetDirectory: string, droppedEntries: Promise<DroppedEntry[]>) => {
      if (!stateKey) return;
      const blockedReason = uploadBlockedReason(serverId);
      if (blockedReason) {
        toast.error(t(blockedReason));
        return;
      }
      const queue = workspaceUploadQueue({ stateKey, serverId, cwd: workspaceRoot });
      void queue.prepare(async ({ queuedNamesIn }) => {
        let entries: DroppedEntry[];
        try {
          entries = await droppedEntries;
        } catch {
          toast.error(t("workspace.fileExplorer.upload.readFailed"));
          return null;
        }
        if (entries.length === 0) return null;
        const existingNames = namesIn(await listDirectory(targetDirectory));
        for (const name of queuedNamesIn(targetDirectory)) existingNames.add(name);
        const plan = planUpload({ targetDirectory, entries, existingNames });
        const decision: ConflictDecision =
          plan.conflicts.length > 0 ? await askAboutConflicts(t, plan.conflicts) : "replace";
        return { targetDirectory, items: resolveConflicts(plan, decision) };
      });
    },
    [listDirectory, serverId, stateKey, t, toast, workspaceRoot],
  );
}

/**
 * Queues live per workspace for the whole app session, so uploads outlive the pane that
 * started them. A mounted pane registers how to show settled uploads; without one, the next
 * pane lists fresh folders anyway.
 */
const queues = new Map<string, WorkspaceUploadQueue>();
const settledHandlers = new Map<string, (result: UploadRunResult) => Promise<void>>();

function workspaceUploadQueue(input: {
  stateKey: string;
  serverId: string;
  cwd: string;
}): WorkspaceUploadQueue {
  const existing = queues.get(input.stateKey);
  if (existing) return existing;
  const { stateKey, serverId, cwd } = input;
  const queue: WorkspaceUploadQueue = new WorkspaceUploadQueue({
    cwd,
    uploadEntry: uploadThroughCurrentClient(serverId),
    slots: uploadSlotsForHost(serverId),
    onStatus: (status) => {
      useExplorerUploadStore.getState().setUpload(stateKey, toPaneStatus(status, queue));
    },
    onSettled: async (result) => {
      await settledHandlers.get(stateKey)?.(result);
    },
  });
  queues.set(stateKey, queue);
  return queue;
}

/** Uploads through whichever client the host has when the item starts, across reconnects. */
function uploadThroughCurrentClient(serverId: string): UploadEntry {
  return (input) => {
    const client = useSessionStore.getState().sessions[serverId]?.client;
    if (!client) {
      return Promise.reject(new Error(i18n.t("workspace.terminal.hostDisconnected")));
    }
    return client.uploadFileEntry(input);
  };
}

function toPaneStatus(
  status: UploadQueueStatus,
  queue: WorkspaceUploadQueue,
): ExplorerUploadStatus | null {
  if (status.status === "idle") return null;
  if (status.status === "failed") return status;
  return { ...status, cancel: () => queue.cancel() };
}

/** Why this host cannot take an upload into the workspace now, if it cannot. */
function uploadBlockedReason(serverId: string): string | null {
  const session = useSessionStore.getState().sessions[serverId];
  if (!session?.client) return "workspace.terminal.hostDisconnected";
  // COMPAT(fsEntryUpload): added in v0.22.0, remove gate after 2027-06-14.
  if (session.serverInfo?.features?.fsEntryUpload !== true) {
    return "workspace.fileExplorer.upload.updateHost";
  }
  return null;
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
