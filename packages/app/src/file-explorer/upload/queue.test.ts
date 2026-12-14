import { describe, expect, it } from "vitest";
import type {
  FileEntryUploadInput,
  FileEntryUploadResult,
} from "@getpaseo/client/internal/daemon-client-core";
import type { UploadItem } from "./plan";
import {
  WorkspaceUploadQueue,
  type UploadBatch,
  type UploadQueueStatus,
  type UploadRunResult,
} from "./queue";
import { UploadSlots } from "./slots";

interface HeldUpload {
  path: string;
  overwrite: boolean;
  content: string;
  /** Answers the upload: success, or the daemon's error. */
  finish: (error?: string) => void;
}

/**
 * A daemon stand-in that holds every upload open until the test finishes it, so tests decide
 * the order uploads end in. An aborted upload ends the way the daemon answers an early end.
 */
function createHost() {
  const held: HeldUpload[] = [];
  const files = new Map<string, string>();
  async function uploadEntry(input: FileEntryUploadInput): Promise<FileEntryUploadResult> {
    let content = "";
    if (input.entry.kind === "file") {
      const bytes = await input.entry.readChunk(0, input.entry.size);
      content = new TextDecoder().decode(bytes);
      input.onProgress?.(input.entry.size);
    }
    return new Promise((resolve) => {
      const upload: HeldUpload = {
        path: input.path,
        overwrite: input.overwrite,
        content,
        finish: (error) => respond(error ?? null),
      };
      function respond(error: string | null) {
        const index = held.indexOf(upload);
        if (index === -1) return;
        held.splice(index, 1);
        if (error === null) files.set(input.path, content);
        resolve({
          cwd: input.cwd,
          path: input.path,
          uploadedPath: error === null ? input.path : null,
          success: error === null,
          error,
          requestId: "req",
        });
      }
      input.signal?.addEventListener("abort", () => respond("Upload size mismatch"));
      held.push(upload);
    });
  }
  return {
    files,
    uploadEntry,
    /** Uploads the daemon is receiving now. */
    held,
    finish: (path: string, error?: string) => {
      const upload = held.find((candidate) => candidate.path === path);
      if (!upload) throw new Error(`No upload in flight for ${path}`);
      upload.finish(error);
    },
  };
}

function createQueue(options: { host: ReturnType<typeof createHost>; slots?: UploadSlots }) {
  const statuses: UploadQueueStatus[] = [];
  const settled: UploadRunResult[] = [];
  const queue = new WorkspaceUploadQueue({
    cwd: "/workspace",
    uploadEntry: options.host.uploadEntry,
    slots: options.slots ?? new UploadSlots(4),
    onStatus: (status) => statuses.push(status),
    onSettled: async (result) => {
      settled.push(result);
    },
  });
  return { queue, statuses, settled };
}

function file(destination: string, content = destination, overwrite = false): UploadItem {
  const bytes = new TextEncoder().encode(content);
  return {
    destination,
    overwrite,
    entry: {
      kind: "file",
      path: destination,
      size: bytes.byteLength,
      readChunk: (start, end) => bytes.subarray(start, end),
    },
  };
}

function batch(items: UploadItem[], targetDirectory = "."): UploadBatch {
  return { targetDirectory, items };
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function heldPaths(host: ReturnType<typeof createHost>): string[] {
  return host.held.map((upload) => upload.path).sort();
}

describe("WorkspaceUploadQueue", () => {
  it("uploads a drop, reports byte progress, and settles once", async () => {
    const host = createHost();
    const { queue, statuses, settled } = createQueue({ host });

    await queue.prepare(async () => batch([file("a.txt", "hello"), file("b.txt", "world!")]));
    await settle();
    expect(statuses.at(-1)).toEqual({
      status: "uploading",
      progress: { completedItems: 0, totalItems: 2, sentBytes: 11, totalBytes: 11 },
      failures: [],
      preparing: false,
    });

    host.finish("a.txt");
    host.finish("b.txt");
    await settle();

    expect(Object.fromEntries(host.files)).toEqual({ "a.txt": "hello", "b.txt": "world!" });
    expect(settled).toEqual([
      {
        batches: [{ targetDirectory: ".", uploadedPaths: ["a.txt", "b.txt"], singleFile: false }],
        cancelled: false,
      },
    ]);
    expect(statuses.at(-1)).toEqual({ status: "idle" });
  });

  it("joins a drop made during a run to that run instead of refusing it", async () => {
    const host = createHost();
    const { queue, statuses, settled } = createQueue({ host });

    await queue.prepare(async () => batch([file("a.txt")]));
    await settle();
    await queue.prepare(async () => batch([file("docs/b.txt")], "docs"));
    await settle();

    expect(heldPaths(host)).toEqual(["a.txt", "docs/b.txt"]);
    expect(statuses.at(-1)).toMatchObject({
      status: "uploading",
      progress: { completedItems: 0, totalItems: 2 },
    });

    host.finish("a.txt");
    await settle();
    expect(settled).toEqual([]);

    host.finish("docs/b.txt");
    await settle();
    expect(settled).toEqual([
      {
        batches: [
          { targetDirectory: ".", uploadedPaths: ["a.txt"], singleFile: true },
          { targetDirectory: "docs", uploadedPaths: ["docs/b.txt"], singleFile: true },
        ],
        cancelled: false,
      },
    ]);
  });

  it("uploads to the same destination one drop after another", async () => {
    const host = createHost();
    const { queue } = createQueue({ host });

    await queue.prepare(async () => batch([file("notes.txt", "first")]));
    await queue.prepare(async () => batch([file("notes.txt", "second", true)]));
    await settle();
    expect(host.held.map((upload) => [upload.path, upload.overwrite])).toEqual([
      ["notes.txt", false],
    ]);

    host.finish("notes.txt");
    await settle();
    expect(host.held.map((upload) => [upload.path, upload.overwrite])).toEqual([
      ["notes.txt", true],
    ]);

    host.finish("notes.txt");
    await settle();
    expect(host.files.get("notes.txt")).toBe("second");
  });

  it("shares the host's parallel slots between workspaces", async () => {
    const host = createHost();
    const slots = new UploadSlots(2);
    const first = createQueue({ host, slots });
    const second = createQueue({ host, slots });

    await first.queue.prepare(async () => batch([file("a1"), file("a2")]));
    await second.queue.prepare(async () => batch([file("b1"), file("b2")]));
    await settle();
    expect(heldPaths(host)).toEqual(["a1", "a2"]);

    host.finish("a1");
    await settle();
    expect(heldPaths(host)).toEqual(["a2", "b1"]);

    host.finish("a2");
    await settle();
    expect(heldPaths(host)).toEqual(["b1", "b2"]);
  });

  it("prepares one drop at a time and lets the next see what the last one queued", async () => {
    const host = createHost();
    const { queue, statuses } = createQueue({ host });
    let answerDialog: () => void = () => {};
    const dialogAnswered = new Promise<void>((resolve) => {
      answerDialog = resolve;
    });
    const order: string[] = [];
    let namesSeenBySecond: string[] = [];

    const firstDrop = queue.prepare(async () => {
      order.push("first started");
      await dialogAnswered;
      order.push("first answered");
      return batch([file("report.pdf"), file("assets/logo.svg")]);
    });
    const secondDrop = queue.prepare(async ({ queuedNamesIn }) => {
      order.push("second started");
      namesSeenBySecond = Array.from(queuedNamesIn(".")).sort();
      return null;
    });
    await settle();
    expect(order).toEqual(["first started"]);
    expect(statuses.at(-1)).toMatchObject({ status: "uploading", preparing: true });

    answerDialog();
    await Promise.all([firstDrop, secondDrop]);

    expect(order).toEqual(["first started", "first answered", "second started"]);
    expect(namesSeenBySecond).toEqual(["assets", "report.pdf"]);
  });

  it("cancels running, queued, and still-preparing uploads, then starts afresh", async () => {
    const host = createHost();
    const { queue, statuses, settled } = createQueue({ host, slots: new UploadSlots(1) });
    let answerDialog: () => void = () => {};
    const dialogAnswered = new Promise<void>((resolve) => {
      answerDialog = resolve;
    });

    await queue.prepare(async () => batch([file("a.txt"), file("b.txt")]));
    const pendingDrop = queue.prepare(async () => {
      await dialogAnswered;
      return batch([file("c.txt")]);
    });
    await settle();
    expect(heldPaths(host)).toEqual(["a.txt"]);

    queue.cancel();
    expect(statuses.at(-1)).toEqual({ status: "idle" });
    answerDialog();
    await pendingDrop;
    await settle();

    expect(host.held).toEqual([]);
    expect(host.files.size).toBe(0);
    expect(settled).toEqual([
      {
        batches: [{ targetDirectory: ".", uploadedPaths: [], singleFile: false }],
        cancelled: true,
      },
    ]);
    expect(statuses.at(-1)).toEqual({ status: "idle" });

    await queue.prepare(async () => batch([file("d.txt")]));
    await settle();
    host.finish("d.txt");
    await settle();
    expect(Array.from(host.files.keys())).toEqual(["d.txt"]);
  });

  it("keeps uploading after a failure and reports the failures once the run settles", async () => {
    const host = createHost();
    const { queue, statuses } = createQueue({ host });

    await queue.prepare(async () => batch([file("a.txt"), file("b.txt"), file("c.txt")]));
    await settle();
    host.finish("b.txt", '"b.txt" already exists');
    await settle();
    expect(statuses.at(-1)).toMatchObject({
      status: "uploading",
      failures: [{ destination: "b.txt", error: '"b.txt" already exists' }],
    });

    host.finish("a.txt");
    host.finish("c.txt");
    await settle();

    expect(statuses.at(-1)).toEqual({
      status: "failed",
      failures: [{ destination: "b.txt", error: '"b.txt" already exists' }],
      totalItems: 3,
    });
  });

  it("lists a path that fails in two drops once, with its latest error", async () => {
    const host = createHost();
    const { queue, statuses } = createQueue({ host });

    await queue.prepare(async () => batch([file("notes.txt")]));
    await queue.prepare(async () => batch([file("notes.txt", "again", true)]));
    await settle();
    host.finish("notes.txt", "Permission denied");
    await settle();
    host.finish("notes.txt", "Disk full");
    await settle();

    expect(statuses.at(-1)).toEqual({
      status: "failed",
      failures: [{ destination: "notes.txt", error: "Disk full" }],
      totalItems: 2,
    });
  });

  it("settles a drop whose items were all skipped without uploading anything", async () => {
    const host = createHost();
    const { queue, statuses, settled } = createQueue({ host });

    await queue.prepare(async () => batch([]));
    await settle();

    expect(settled).toEqual([]);
    expect(statuses.at(-1)).toEqual({ status: "idle" });
  });
});
