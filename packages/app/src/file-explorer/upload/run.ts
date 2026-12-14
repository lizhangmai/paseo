import type {
  FileEntryUploadContent,
  FileEntryUploadInput,
  FileEntryUploadResult,
} from "@getpaseo/client/internal/daemon-client-core";
import type { DroppedEntry, UploadItem } from "./plan";

export type UploadEntry = (input: FileEntryUploadInput) => Promise<FileEntryUploadResult>;

export interface UploadProgress {
  completedItems: number;
  totalItems: number;
  sentBytes: number;
  totalBytes: number;
}

export interface UploadFailure {
  destination: string;
  /** The daemon's or connection's message; null when the daemon gave none. */
  error: string | null;
}

export interface UploadOutcome {
  uploadedPaths: string[];
  failures: UploadFailure[];
  cancelled: boolean;
}

/** Uploads in parallel up to this many items, so many small files are not one round trip each. */
const MAX_PARALLEL_UPLOADS = 4;

/**
 * Uploads every item and settles with what landed and what failed. Aborting `signal` stops new
 * uploads and ends the ones in flight; the daemon keeps none of their bytes.
 */
export async function runUpload(input: {
  uploadEntry: UploadEntry;
  cwd: string;
  items: readonly UploadItem[];
  signal: AbortSignal;
  onProgress: (progress: UploadProgress) => void;
}): Promise<UploadOutcome> {
  const { uploadEntry, cwd, items, signal, onProgress } = input;
  const sentBytesByItem = new Map<UploadItem, number>();
  const totalBytes = items.reduce((total, item) => total + entrySize(item), 0);
  const uploadedPaths: string[] = [];
  const failures: UploadFailure[] = [];
  let completedItems = 0;
  let nextIndex = 0;

  function reportProgress(): void {
    let sentBytes = 0;
    for (const bytes of sentBytesByItem.values()) sentBytes += bytes;
    onProgress({ completedItems, totalItems: items.length, sentBytes, totalBytes });
  }

  async function uploadItem(item: UploadItem): Promise<void> {
    try {
      const result = await uploadEntry({
        cwd,
        path: item.destination,
        entry: uploadContentOf(item.entry),
        overwrite: item.overwrite,
        signal,
        onProgress: (sentBytes) => {
          sentBytesByItem.set(item, sentBytes);
          reportProgress();
        },
      });
      if (result.success && result.uploadedPath) {
        uploadedPaths.push(result.uploadedPath);
      } else if (!signal.aborted) {
        failures.push({ destination: item.destination, error: result.error });
      }
    } catch (error) {
      if (!signal.aborted) {
        failures.push({
          destination: item.destination,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    sentBytesByItem.set(item, entrySize(item));
    completedItems += 1;
    reportProgress();
  }

  async function work(): Promise<void> {
    while (nextIndex < items.length && !signal.aborted) {
      const item = items[nextIndex];
      nextIndex += 1;
      await uploadItem(item);
    }
  }

  reportProgress();
  const workerCount = Math.min(MAX_PARALLEL_UPLOADS, items.length);
  await Promise.all(Array.from({ length: workerCount }, work));
  return { uploadedPaths, failures, cancelled: signal.aborted };
}

function uploadContentOf(entry: DroppedEntry): FileEntryUploadContent {
  if (entry.kind === "directory") return { kind: "directory" };
  return { kind: "file", size: entry.size, readChunk: entry.readChunk };
}

function entrySize(item: UploadItem): number {
  return item.entry.kind === "file" ? item.entry.size : 0;
}
