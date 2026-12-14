import { describe, expect, it } from "vitest";
import { dropDirectoryFor, isInDropDirectory, readDropRow, dropRowDataSet } from "./drop-target";

describe("dropDirectoryFor", () => {
  it("drops into a folder, beside a file, and at the root elsewhere", () => {
    expect(dropDirectoryFor({ path: "src/assets", kind: "directory" })).toBe("src/assets");
    expect(dropDirectoryFor({ path: "src/assets/logo.svg", kind: "file" })).toBe("src/assets");
    expect(dropDirectoryFor({ path: "README.md", kind: "file" })).toBe(".");
    expect(dropDirectoryFor(null)).toBe(".");
  });
});

describe("isInDropDirectory", () => {
  it("lights the target folder and everything inside it", () => {
    expect(isInDropDirectory("src", "src")).toBe(true);
    expect(isInDropDirectory("src/index.ts", "src")).toBe(true);
    expect(isInDropDirectory("src-old/index.ts", "src")).toBe(false);
  });

  it("lights no row for a root drop or when nothing is dragged", () => {
    expect(isInDropDirectory("src", ".")).toBe(false);
    expect(isInDropDirectory("src", null)).toBe(false);
  });
});

describe("readDropRow", () => {
  it("reads back the row a dataSet marks, as the DOM camelizes it", () => {
    const dataset = dropRowDataSet({ path: "docs/guide.md", kind: "file" });

    expect(readDropRow(dataset)).toEqual({ path: "docs/guide.md", kind: "file" });
    expect(readDropRow({})).toBeNull();
    expect(readDropRow({ explorerDropPath: "docs", explorerDropKind: "link" })).toBeNull();
  });
});
