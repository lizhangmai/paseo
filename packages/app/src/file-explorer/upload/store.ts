import { create } from "zustand";
import type { UploadQueueStatus } from "./queue";

/**
 * A workspace's uploads as the Files pane shows them. It lives outside the pane so uploads that
 * keep running while the pane is closed still show when the pane comes back.
 */
export type ExplorerUploadStatus =
  | (Extract<UploadQueueStatus, { status: "uploading" }> & { cancel: () => void })
  | Extract<UploadQueueStatus, { status: "failed" }>;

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
