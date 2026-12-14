import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";
import X from "lucide-react-native/icons/x";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import type { Theme } from "@/styles/theme";
import type { UploadFailure, UploadProgress } from "./queue";
import { useExplorerUploadStore } from "./store";

const ThemedSpinner = withUnistyles(LoadingSpinner);
const ThemedX = withUnistyles(X);
const ThemedAlert = withUnistyles(TriangleAlert);
const mutedColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const destructiveColor = (theme: Theme) => ({ color: theme.colors.destructive });

/** Failures listed once uploads settle; the rest are counted. */
const LISTED_FAILURES = 3;

/**
 * The Files pane's upload line: progress with a cancel while files stream, then what failed
 * until the user dismisses it. Clean uploads leave no line; the new entries show in the tree.
 */
export function UploadStatusBar({ stateKey }: { stateKey: string }) {
  const upload = useExplorerUploadStore((state) => state.uploads[stateKey]);
  const setUpload = useExplorerUploadStore((state) => state.setUpload);
  const dismiss = useCallback(() => setUpload(stateKey, null), [setUpload, stateKey]);

  if (!upload) return null;
  if (upload.status === "uploading") {
    return (
      <UploadingLine
        progress={upload.progress}
        failedCount={upload.failures.length}
        onCancel={upload.cancel}
      />
    );
  }
  return (
    <FailedLine failures={upload.failures} totalItems={upload.totalItems} onDismiss={dismiss} />
  );
}

function UploadingLine({
  progress,
  failedCount,
  onCancel,
}: {
  progress: UploadProgress;
  failedCount: number;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const fraction = progress.totalBytes > 0 ? progress.sentBytes / progress.totalBytes : 0;
  const percent = Math.round(fraction * 100);
  const fillStyle = useMemo(
    () => [styles.progressFill, { width: `${percent}%` as const }],
    [percent],
  );
  // Nothing is counted until the first drop is read and its conflicts answered.
  const isPreparing = progress.totalItems === 0;
  const label = isPreparing
    ? t("workspace.fileExplorer.upload.preparing")
    : t("workspace.fileExplorer.upload.progress", {
        completed: progress.completedItems,
        total: progress.totalItems,
        percent,
      });

  return (
    <View style={styles.container} testID="files-upload-status">
      <View style={styles.line}>
        <ThemedSpinner size={14} uniProps={mutedColor} />
        <Text style={styles.label} numberOfLines={1}>
          {label}
        </Text>
        {failedCount > 0 ? (
          <Text style={styles.failedCount} numberOfLines={1} testID="files-upload-failed-count">
            {t("workspace.fileExplorer.upload.failedCount", { failed: failedCount })}
          </Text>
        ) : null}
        <ToolbarButton
          label={t("workspace.fileExplorer.upload.cancel")}
          hitSlop={8}
          onPress={onCancel}
          testID="files-upload-cancel"
        >
          <ThemedX size={14} uniProps={mutedColor} />
        </ToolbarButton>
      </View>
      <View style={styles.progressTrack}>
        <View style={fillStyle} />
      </View>
    </View>
  );
}

function FailedLine({
  failures,
  totalItems,
  onDismiss,
}: {
  failures: UploadFailure[];
  totalItems: number;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const listed = failures.slice(0, LISTED_FAILURES);
  const unlisted = failures.length - listed.length;

  return (
    <View style={styles.container} testID="files-upload-failed">
      <View style={styles.line}>
        <ThemedAlert size={14} uniProps={destructiveColor} />
        <View style={styles.failureText}>
          <Text style={styles.label} numberOfLines={1}>
            {t("workspace.fileExplorer.upload.failedSummary", {
              failed: failures.length,
              total: totalItems,
            })}
          </Text>
          {listed.map((failure) => (
            <Text key={failure.destination} style={styles.detail} numberOfLines={2}>
              {`${failure.destination}: ${failure.error ?? t("workspace.fileExplorer.upload.failed")}`}
            </Text>
          ))}
          {unlisted > 0 ? (
            <Text style={styles.detail} numberOfLines={1}>
              {t("workspace.fileExplorer.upload.moreFailures", { more: unlisted })}
            </Text>
          ) : null}
        </View>
        <ToolbarButton
          label={t("workspace.fileExplorer.upload.dismiss")}
          hitSlop={8}
          onPress={onDismiss}
          testID="files-upload-dismiss"
        >
          <ThemedX size={14} uniProps={mutedColor} />
        </ToolbarButton>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
    paddingVertical: theme.spacing[1.5],
    paddingLeft: theme.spacing[3],
    paddingRight: theme.spacing[1.5],
    gap: theme.spacing[1.5],
  },
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  failureText: {
    flex: 1,
    minWidth: 0,
  },
  label: {
    flexShrink: 1,
    flexGrow: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  failedCount: {
    flexShrink: 0,
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
  },
  detail: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  progressTrack: {
    height: 2,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface2,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    backgroundColor: theme.colors.primary,
  },
}));
