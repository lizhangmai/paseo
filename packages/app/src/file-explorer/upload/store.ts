import { create } from "zustand";
import type { UploadFailure, UploadProgress } from "./run";

/**
 * A workspace's upload as the Files pane shows it. It lives outside the pane so an upload that
 * keeps running while the pane is closed still shows when the pane comes back.
 */
export type ExplorerUploadStatus =
  | { status: "uploading"; progress: UploadProgress; cancel: () => void }
  | { status: "failed"; failures: UploadFailure[]; totalItems: number };

interface ExplorerUploadStore {
  uploads: Record<string, ExplorerUploadStatus>;
  setUpload: (stateKey: string, upload: ExplorerUploadStatus | null) => void;
}

export const useExplorerUploadStore = create<ExplorerUploadStore>((set) => ({
  uploads: {},
  setUpload: (stateKey, upload) =>
    set((state) => {
      const uploads = { ...state.uploads };
      if (upload) {
        uploads[stateKey] = upload;
      } else {
        delete uploads[stateKey];
      }
      return { uploads };
    }),
}));
