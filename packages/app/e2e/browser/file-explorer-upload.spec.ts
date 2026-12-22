import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "../support/fixtures";
import { expectFileTabOpen, openFileExplorer } from "../support/helpers/file-explorer";
import { gotoWorkspace } from "../support/helpers/launcher";
import { daemonWsRoutePattern } from "../support/helpers/daemon-port";
import { parseWsJsonFrame } from "../support/helpers/ws-frames";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";

let workspace: SeededWorkspace;

interface DroppedFile {
  name: string;
  content: string;
}

/** Drops device files on `target` the way a desktop drag delivers them. */
async function dropFiles(page: Page, target: Locator, files: DroppedFile[]): Promise<void> {
  const dataTransfer = await page.evaluateHandle((specs) => {
    const transfer = new DataTransfer();
    for (const spec of specs) transfer.items.add(new File([spec.content], spec.name));
    return transfer;
  }, files);
  await target.dispatchEvent("dragenter", { dataTransfer });
  await target.dispatchEvent("dragover", { dataTransfer });
  await target.dispatchEvent("drop", { dataTransfer });
}

function treeEntry(page: Page, name: string): Locator {
  return page.getByTestId("file-explorer-tree-scroll").getByText(name, { exact: true }).first();
}

function readWorkspaceFile(relativePath: string): Promise<string> {
  return readFile(path.join(workspace.repoPath, relativePath), "utf8").catch(() => "<missing>");
}

async function hideUploadCapability(page: Page): Promise<void> {
  await page.routeWebSocket(daemonWsRoutePattern(), (browserSocket) => {
    const serverSocket = browserSocket.connectToServer();
    browserSocket.onMessage((message) => serverSocket.send(message));
    serverSocket.onMessage((message) => {
      const envelope = parseWsJsonFrame<{
        message?: {
          type?: string;
          payload?: { status?: string; features?: Record<string, unknown> };
        };
      }>(message);
      if (
        envelope?.message?.type === "status" &&
        envelope.message.payload?.status === "server_info"
      ) {
        envelope.message.payload.features = {
          ...envelope.message.payload.features,
          fsEntryUpload: false,
        };
        browserSocket.send(JSON.stringify(envelope));
        return;
      }
      browserSocket.send(message);
    });
  });
}

test.beforeEach(async () => {
  workspace = await seedWorkspace({
    repoPrefix: "file-explorer-upload-",
    repo: { files: [{ path: "assets/existing.txt", content: "kept\n" }] },
  });
});

test.afterEach(async () => {
  await workspace?.cleanup();
});

test("uploads a file dropped on a folder into that folder and opens it", async ({ page }) => {
  await gotoWorkspace(page, workspace.workspaceId);
  await openFileExplorer(page);

  await dropFiles(page, treeEntry(page, "assets"), [{ name: "logo.txt", content: "dropped\n" }]);

  await expect.poll(() => readWorkspaceFile("assets/logo.txt")).toBe("dropped\n");
  await expect(treeEntry(page, "logo.txt")).toBeVisible();
  await expectFileTabOpen(page, "assets/logo.txt");
  await expect(page.getByTestId("files-upload-status")).toBeHidden();
});

test("uploads selected files from a folder context menu", async ({ page }) => {
  await gotoWorkspace(page, workspace.workspaceId);
  await openFileExplorer(page);

  await treeEntry(page, "assets").click({ button: "right" });
  const chooser = page.waitForEvent("filechooser");
  await page.getByText("Upload files…", { exact: true }).click();
  await (
    await chooser
  ).setFiles([
    { name: "picked.txt", mimeType: "text/plain", buffer: Buffer.from("picked\n") },
    { name: "second.txt", mimeType: "text/plain", buffer: Buffer.from("second\n") },
  ]);

  await expect.poll(() => readWorkspaceFile("assets/picked.txt")).toBe("picked\n");
  await expect.poll(() => readWorkspaceFile("assets/second.txt")).toBe("second\n");
  await expect(page.getByTestId("files-upload-status")).toBeHidden();
});

test("drops beside a file and at the root of the empty area", async ({ page }) => {
  await gotoWorkspace(page, workspace.workspaceId);
  await openFileExplorer(page);
  await treeEntry(page, "assets").click();
  await expect(treeEntry(page, "existing.txt")).toBeVisible();

  await dropFiles(page, treeEntry(page, "existing.txt"), [
    { name: "a.txt", content: "a" },
    { name: "b.txt", content: "b" },
  ]);
  await expect.poll(() => readWorkspaceFile("assets/a.txt")).toBe("a");
  await expect.poll(() => readWorkspaceFile("assets/b.txt")).toBe("b");
  await expect(treeEntry(page, "b.txt")).toBeVisible();
  await expect(page.getByTestId("files-upload-status")).toBeHidden();

  await dropFiles(page, page.getByTestId("files-empty-area"), [{ name: "root.txt", content: "r" }]);
  await expect.poll(() => readWorkspaceFile("root.txt")).toBe("r");
});

test("asks before replacing an existing file and keeps it when skipped", async ({ page }) => {
  await gotoWorkspace(page, workspace.workspaceId);
  await openFileExplorer(page);

  page.once("dialog", (dialog) => void dialog.dismiss());
  await dropFiles(page, page.getByTestId("files-empty-area"), [
    { name: "README.md", content: "skipped\n" },
  ]);
  await expect.poll(() => readWorkspaceFile("README.md")).toBe("# Temp Repo\n");

  const asked = new Promise<string>((resolve) => {
    page.once("dialog", (dialog) => {
      resolve(dialog.message());
      void dialog.accept();
    });
  });
  await dropFiles(page, page.getByTestId("files-empty-area"), [
    { name: "README.md", content: "replaced\n" },
  ]);

  expect(await asked).toContain('A file or folder named "README.md" already exists');
  await expect.poll(() => readWorkspaceFile("README.md")).toBe("replaced\n");
});

test("queues a drop made while another uploads and replaces its file after it lands", async ({
  page,
}) => {
  await gotoWorkspace(page, workspace.workspaceId);
  await openFileExplorer(page);
  const asked = new Promise<string>((resolve) => {
    page.once("dialog", (dialog) => {
      resolve(dialog.message());
      void dialog.accept();
    });
  });

  await dropFiles(page, page.getByTestId("files-empty-area"), [
    { name: "notes.txt", content: "first\n" },
    { name: "other.txt", content: "other\n" },
  ]);
  await dropFiles(page, page.getByTestId("files-empty-area"), [
    { name: "notes.txt", content: "second\n" },
  ]);

  expect(await asked).toContain('A file or folder named "notes.txt" already exists');
  await expect.poll(() => readWorkspaceFile("notes.txt")).toBe("second\n");
  await expect.poll(() => readWorkspaceFile("other.txt")).toBe("other\n");
  await expect(page.getByTestId("files-upload-status")).toBeHidden();
  await expect(page.getByTestId("files-upload-failed")).toBeHidden();
});

test("shows what failed to upload until it is dismissed", async ({ page }) => {
  await gotoWorkspace(page, workspace.workspaceId);
  await openFileExplorer(page);

  page.once("dialog", (dialog) => void dialog.accept());
  await dropFiles(page, page.getByTestId("files-empty-area"), [
    { name: "assets", content: "not a folder" },
  ]);

  const failed = page.getByTestId("files-upload-failed");
  await expect(failed).toBeVisible();
  await expect(failed).toContainText("1 of 1 items could not be uploaded");
  await expect(failed).toContainText('assets: A folder named "assets" already exists');
  await expect.poll(() => readWorkspaceFile("assets/existing.txt")).toBe("kept\n");

  await page.getByTestId("files-upload-dismiss").click();
  await expect(failed).toBeHidden();
});

test("tells the user to update a host that cannot take uploads", async ({ page }) => {
  await hideUploadCapability(page);
  await gotoWorkspace(page, workspace.workspaceId);
  await openFileExplorer(page);

  await dropFiles(page, page.getByTestId("files-empty-area"), [{ name: "new.txt", content: "x" }]);

  await expect(page.getByText("Update the host to upload files", { exact: true })).toBeVisible();
  await expect.poll(() => readWorkspaceFile("new.txt")).toBe("<missing>");
});
