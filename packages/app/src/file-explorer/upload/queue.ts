import type {
  FileEntryUploadContent,
  FileEntryUploadInput,
  FileEntryUploadResult,
} from "@getpaseo/client/internal/daemon-client-core";
import type { DroppedEntry, UploadItem } from "./plan";
import type { UploadSlots } from "./slots";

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

/** One drop, planned against its target folder. */
export interface UploadBatch {
  targetDirectory: string;
  items: UploadItem[];
}

/** How a workspace's uploads look from the Files pane, from the first drop until they settle. */
export type UploadQueueStatus =
  | {
      status: "uploading";
      progress: UploadProgress;
      failures: UploadFailure[];
      /** A drop is still being read or waits on a conflict answer. */
      preparing: boolean;
    }
  | { status: "failed"; failures: UploadFailure[]; totalItems: number }
  | { status: "idle" };

export interface SettledBatch {
  targetDirectory: string;
  uploadedPaths: string[];
  /** The drop was a single file, which opens once it lands. */
  singleFile: boolean;
}

/** What a run of uploads left behind once nothing is queued, running, or being prepared. */
export interface UploadRunResult {
  batches: SettledBatch[];
  cancelled: boolean;
}

export interface PrepareContext {
  /** Names directly inside `targetDirectory` that queued or running uploads will create. */
  queuedNamesIn: (targetDirectory: string) => Set<string>;
}

interface WorkspaceUploadQueueOptions {
  cwd: string;
  uploadEntry: UploadEntry;
  slots: UploadSlots;
  onStatus: (status: UploadQueueStatus) => void;
  /** Runs once a run settles; the status shows its final state after this resolves. */
  onSettled: (result: UploadRunResult) => Promise<void>;
}

/** Uploads from drops that overlapped; it ends when the last of them settles. */
interface UploadRun {
  controller: AbortController;
  batches: SettledBatch[];
  failures: UploadFailure[];
  totalItems: number;
  completedItems: number;
  totalBytes: number;
  /** Bytes already sent by items that finished. */
  settledBytes: number;
  preparing: number;
  running: Set<QueuedItem>;
  settled: boolean;
}

interface QueuedItem {
  run: UploadRun;
  batch: SettledBatch;
  destination: string;
  entry: DroppedEntry;
  overwrite: boolean;
  sentBytes: number;
}

/**
 * A workspace's upload queue. Every drop joins the run in progress and shares the host's
 * parallel slots; items for the same destination run one after another, so a later drop that
 * replaces a file lands after the earlier one.
 */
export class WorkspaceUploadQueue {
  private readonly options: WorkspaceUploadQueueOptions;
  private current: UploadRun | null = null;
  private pending: QueuedItem[] = [];
  private readonly inFlight = new Set<string>();
  private preparation: Promise<void> = Promise.resolve();
  private waitingForSlot = false;

  constructor(options: WorkspaceUploadQueueOptions) {
    this.options = options;
  }

  /**
   * Prepares one drop after the drops before it, so its conflict check sees what they queued
   * and conflict dialogs never stack. A run cancelled while the drop prepares drops it.
   */
  prepare(work: (context: PrepareContext) => Promise<UploadBatch | null>): Promise<void> {
    const run = this.ensureRun();
    run.preparing += 1;
    this.publish();
    const prepared = this.preparation.then(() => this.prepareInRun(run, work));
    this.preparation = prepared.catch(() => undefined);
    return prepared;
  }

  private async prepareInRun(
    run: UploadRun,
    work: (context: PrepareContext) => Promise<UploadBatch | null>,
  ): Promise<void> {
    try {
      if (run.controller.signal.aborted) return;
      const batch = await work({ queuedNamesIn: (directory) => this.queuedNamesIn(directory) });
      if (batch && !run.controller.signal.aborted) this.enqueue(run, batch);
    } finally {
      run.preparing -= 1;
      this.publish();
      this.settleIfDone(run);
    }
  }

  /** Stops every upload of the current run, including drops still being prepared. */
  cancel(): void {
    const run = this.current;
    if (!run) return;
    run.controller.abort();
    this.pending = this.pending.filter((item) => item.run !== run);
    this.current = null;
    this.options.onStatus({ status: "idle" });
    this.settleIfDone(run);
  }

  private ensureRun(): UploadRun {
    if (!this.current) {
      this.current = {
        controller: new AbortController(),
        batches: [],
        failures: [],
        totalItems: 0,
        completedItems: 0,
        totalBytes: 0,
        settledBytes: 0,
        preparing: 0,
        running: new Set(),
        settled: false,
      };
    }
    return this.current;
  }

  private queuedNamesIn(targetDirectory: string): Set<string> {
    const prefix = targetDirectory === "." ? "" : `${targetDirectory}/`;
    const names = new Set<string>();
    const destinations = [...this.pending.map((item) => item.destination), ...this.inFlight];
    for (const destination of destinations) {
      if (!destination.startsWith(prefix)) continue;
      names.add(destination.slice(prefix.length).split("/")[0]);
    }
    return names;
  }

  private enqueue(run: UploadRun, batch: UploadBatch): void {
    if (batch.items.length === 0) return;
    const settled: SettledBatch = {
      targetDirectory: batch.targetDirectory,
      uploadedPaths: [],
      singleFile: batch.items.length === 1 && batch.items[0].entry.kind === "file",
    };
    run.batches.push(settled);
    for (const item of batch.items) {
      run.totalItems += 1;
      run.totalBytes += entrySize(item.entry);
      this.pending.push({
        run,
        batch: settled,
        destination: item.destination,
        entry: item.entry,
        overwrite: item.overwrite,
        sentBytes: 0,
      });
    }
    this.pump();
  }

  /** Starts every pending item it may, in queue order, while the host has slots. */
  private pump(): void {
    let index = 0;
    while (index < this.pending.length) {
      const item = this.pending[index];
      if (this.inFlight.has(item.destination)) {
        index += 1;
        continue;
      }
      if (!this.options.slots.tryAcquire()) {
        this.waitForSlot();
        return;
      }
      this.pending.splice(index, 1);
      this.inFlight.add(item.destination);
      item.run.running.add(item);
      void this.upload(item);
    }
  }

  private waitForSlot(): void {
    if (this.waitingForSlot) return;
    this.waitingForSlot = true;
    this.options.slots.waitForSlot(() => {
      this.waitingForSlot = false;
      this.pump();
    });
  }

  private async upload(item: QueuedItem): Promise<void> {
    const { run } = item;
    const signal = run.controller.signal;
    try {
      const result = await this.options.uploadEntry({
        cwd: this.options.cwd,
        path: item.destination,
        entry: uploadContentOf(item.entry),
        overwrite: item.overwrite,
        signal,
        onProgress: (sentBytes) => {
          item.sentBytes = sentBytes;
          this.publish();
        },
      });
      if (result.success && result.uploadedPath) {
        item.batch.uploadedPaths.push(result.uploadedPath);
      } else if (!signal.aborted) {
        recordFailure(run, { destination: item.destination, error: result.error });
      }
    } catch (error) {
      if (!signal.aborted) {
        recordFailure(run, {
          destination: item.destination,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    run.running.delete(item);
    run.completedItems += 1;
    run.settledBytes += entrySize(item.entry);
    this.inFlight.delete(item.destination);
    this.options.slots.release();
    this.pump();
    this.publish();
    this.settleIfDone(run);
  }

  private publish(): void {
    const run = this.current;
    if (!run) return;
    let runningBytes = 0;
    for (const item of run.running) runningBytes += item.sentBytes;
    this.options.onStatus({
      status: "uploading",
      progress: {
        completedItems: run.completedItems,
        totalItems: run.totalItems,
        sentBytes: run.settledBytes + runningBytes,
        totalBytes: run.totalBytes,
      },
      failures: [...run.failures],
      preparing: run.preparing > 0,
    });
  }

  private settleIfDone(run: UploadRun): void {
    const hasPending = this.pending.some((item) => item.run === run);
    if (run.settled || run.preparing > 0 || run.running.size > 0 || hasPending) return;
    run.settled = true;
    const isCurrent = this.current === run;
    if (isCurrent) this.current = null;
    void this.finish(run, isCurrent);
  }

  private async finish(run: UploadRun, isCurrent: boolean): Promise<void> {
    try {
      if (run.completedItems > 0) {
        await this.options.onSettled({
          batches: run.batches,
          cancelled: run.controller.signal.aborted,
        });
      }
    } finally {
      // A drop that arrived while this run settled owns the status line now.
      if (isCurrent && this.current === null) this.options.onStatus(finalStatus(run));
    }
  }
}

/** One failure per destination: a path that fails in two drops keeps its latest error. */
function recordFailure(run: UploadRun, failure: UploadFailure): void {
  const index = run.failures.findIndex((existing) => existing.destination === failure.destination);
  if (index === -1) {
    run.failures.push(failure);
  } else {
    run.failures[index] = failure;
  }
}

function finalStatus(run: UploadRun): UploadQueueStatus {
  if (run.failures.length === 0) return { status: "idle" };
  return { status: "failed", failures: [...run.failures], totalItems: run.totalItems };
}

function uploadContentOf(entry: DroppedEntry): FileEntryUploadContent {
  if (entry.kind === "directory") return { kind: "directory" };
  return { kind: "file", size: entry.size, readChunk: entry.readChunk };
}

function entrySize(entry: DroppedEntry): number {
  return entry.kind === "file" ? entry.size : 0;
}
