import { describe, expect, it } from "vitest";
import type {
  FileEntryUploadInput,
  FileEntryUploadResult,
} from "@getpaseo/client/internal/daemon-client-core";
import type { UploadItem } from "./plan";
import { runUpload, type UploadProgress } from "./run";

function fileItem(destination: string, content: string, overwrite = false): UploadItem {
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

/** A daemon stand-in that stores uploaded bytes and refuses names listed in `refuse`. */
function createUploadTarget(options: { refuse?: Record<string, string> } = {}) {
  const files = new Map<string, string>();
  const requests: Array<Pick<FileEntryUploadInput, "path" | "overwrite">> = [];
  async function uploadEntry(input: FileEntryUploadInput): Promise<FileEntryUploadResult> {
    requests.push({ path: input.path, overwrite: input.overwrite });
    const refusal = options.refuse?.[input.path] ?? null;
    if (input.entry.kind === "file" && refusal === null) {
      let content = "";
      for (let offset = 0; offset < input.entry.size; offset += 2) {
        const end = Math.min(offset + 2, input.entry.size);
        content += new TextDecoder().decode(await input.entry.readChunk(offset, end));
        input.onProgress?.(end);
      }
      files.set(input.path, content);
    }
    return {
      cwd: input.cwd,
      path: input.path,
      uploadedPath: refusal === null ? input.path : null,
      success: refusal === null,
      error: refusal,
      requestId: "req",
    };
  }
  return { files, requests, uploadEntry };
}

describe("runUpload", () => {
  it("uploads every item and reports byte progress up to the total", async () => {
    const target = createUploadTarget();
    const progress: UploadProgress[] = [];

    const outcome = await runUpload({
      uploadEntry: target.uploadEntry,
      cwd: "/workspace",
      items: [fileItem("a.txt", "hello"), fileItem("docs/b.txt", "world!")],
      signal: new AbortController().signal,
      onProgress: (update) => progress.push(update),
    });

    expect(outcome).toEqual({
      uploadedPaths: ["a.txt", "docs/b.txt"],
      failures: [],
      cancelled: false,
    });
    expect(Object.fromEntries(target.files)).toEqual({ "a.txt": "hello", "docs/b.txt": "world!" });
    expect(progress[0]).toEqual({ completedItems: 0, totalItems: 2, sentBytes: 0, totalBytes: 11 });
    expect(progress.at(-1)).toEqual({
      completedItems: 2,
      totalItems: 2,
      sentBytes: 11,
      totalBytes: 11,
    });
  });

  it("keeps uploading after one item fails and reports the failure", async () => {
    const target = createUploadTarget({ refuse: { "b.txt": '"b.txt" already exists' } });

    const outcome = await runUpload({
      uploadEntry: target.uploadEntry,
      cwd: "/workspace",
      items: [fileItem("a.txt", "a"), fileItem("b.txt", "b"), fileItem("c.txt", "c")],
      signal: new AbortController().signal,
      onProgress: () => {},
    });

    expect(outcome).toEqual({
      uploadedPaths: ["a.txt", "c.txt"],
      failures: [{ destination: "b.txt", error: '"b.txt" already exists' }],
      cancelled: false,
    });
  });

  it("passes the overwrite choice through for each item", async () => {
    const target = createUploadTarget();

    await runUpload({
      uploadEntry: target.uploadEntry,
      cwd: "/workspace",
      items: [fileItem("a.txt", "a", true), fileItem("b.txt", "b")],
      signal: new AbortController().signal,
      onProgress: () => {},
    });

    expect(target.requests).toEqual([
      { path: "a.txt", overwrite: true },
      { path: "b.txt", overwrite: false },
    ]);
  });

  it("starts nothing after cancel and does not count cancelled items as failures", async () => {
    const controller = new AbortController();
    const target = createUploadTarget();
    const items = Array.from({ length: 10 }, (_, index) => fileItem(`f${index}.txt`, "x"));

    const outcome = await runUpload({
      uploadEntry: async (input) => {
        controller.abort();
        const result = await target.uploadEntry(input);
        return { ...result, uploadedPath: null, success: false, error: "Upload size mismatch" };
      },
      cwd: "/workspace",
      items,
      signal: controller.signal,
      onProgress: () => {},
    });

    expect(outcome).toEqual({ uploadedPaths: [], failures: [], cancelled: true });
    expect(target.requests.length).toBeLessThanOrEqual(4);
  });
});
