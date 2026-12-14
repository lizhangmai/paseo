import { describe, expect, it } from "vitest";
import { planUpload, resolveConflicts, type DroppedEntry } from "./plan";

function file(path: string): DroppedEntry {
  return { kind: "file", path, size: 1, readChunk: () => new Uint8Array([1]) };
}

function directory(path: string): DroppedEntry {
  return { kind: "directory", path };
}

function destinations(items: ReturnType<typeof resolveConflicts>) {
  return items.map((item) => [item.destination, item.entry.kind, item.overwrite]);
}

describe("planUpload", () => {
  it("places dropped entries under the target folder and keeps only empty folders", () => {
    const plan = planUpload({
      targetDirectory: "src/assets",
      entries: [
        file("logo.svg"),
        directory("icons"),
        file("icons/add.svg"),
        directory("icons/empty"),
        directory("fonts"),
      ],
      existingNames: new Set(),
    });

    expect(plan.conflicts).toEqual([]);
    expect(destinations(plan.items)).toEqual([
      ["src/assets/logo.svg", "file", false],
      ["src/assets/icons/add.svg", "file", false],
      ["src/assets/icons/empty", "directory", false],
      ["src/assets/fonts", "directory", false],
    ]);
  });

  it("drops at the workspace root without a leading folder", () => {
    const plan = planUpload({
      targetDirectory: ".",
      entries: [file("README.md")],
      existingNames: new Set(),
    });

    expect(destinations(plan.items)).toEqual([["README.md", "file", false]]);
  });

  it("reports only top-level names that already exist", () => {
    const plan = planUpload({
      targetDirectory: ".",
      entries: [directory("docs"), file("docs/guide.md"), file("notes.txt"), file("new.txt")],
      existingNames: new Set(["docs", "notes.txt", "guide.md"]),
    });

    expect(plan.conflicts).toEqual(["docs", "notes.txt"]);
  });
});

describe("resolveConflicts", () => {
  const plan = planUpload({
    targetDirectory: ".",
    entries: [directory("docs"), file("docs/guide.md"), file("notes.txt"), file("new.txt")],
    existingNames: new Set(["docs", "notes.txt"]),
  });

  it("replacing overwrites every file inside the conflicting entries", () => {
    expect(destinations(resolveConflicts(plan, "replace"))).toEqual([
      ["docs/guide.md", "file", true],
      ["notes.txt", "file", true],
      ["new.txt", "file", false],
    ]);
  });

  it("skipping leaves the conflicting entries out", () => {
    expect(destinations(resolveConflicts(plan, "skip"))).toEqual([["new.txt", "file", false]]);
  });
});
