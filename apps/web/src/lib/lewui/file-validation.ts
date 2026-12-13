// Source: ui.harlew.com
// Component: file-validation
// Version: 0.12.0

// File picking rules shared by the Composer's attachments and FileDropzone.
// A rejected file gets one short sentence, so the caller can show it beside
// the file or in the control's error slot.

export type FileValidationOptions = {
  // A native accept value: MIME types, extensions, or "image/*".
  accept?: string;
  // The largest file accepted, in bytes.
  maxFileSize?: number;
};

// "4 B", "12 KB", "1.5 MB".
export function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    const value = bytes / (1024 * 1024);
    return `${Number.isInteger(value) ? value : value.toFixed(1)} MB`;
  }
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export function matchesAccept(file: File, accept?: string): boolean {
  if (!accept) return true;
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  return accept
    .split(",")
    .map((rule) => rule.trim().toLowerCase())
    .filter(Boolean)
    .some((rule) => {
      if (rule.startsWith(".")) return name.endsWith(rule);
      if (rule.endsWith("/*")) return type.startsWith(rule.slice(0, -1));
      return type === rule;
    });
}

/**
 * Why a single file is refused, or undefined when it passes the type and size
 * rules. The count limit belongs to the list, not the file, so it has its own
 * message below.
 */
export function fileValidationError(
  file: File,
  { accept, maxFileSize }: FileValidationOptions = {},
): string | undefined {
  if (!matchesAccept(file, accept)) {
    return `${file.name} is not an accepted file type.`;
  }
  if (maxFileSize !== undefined && file.size > maxFileSize) {
    return `${file.name} is larger than ${formatFileSize(maxFileSize)}.`;
  }
  return undefined;
}

// The message a list shows when it already holds its maximum.
export function maxFilesError(
  maxFiles: number,
  action: "attach" | "add" = "attach",
): string {
  if (maxFiles === 0) {
    return action === "attach"
      ? "Attachments are not allowed."
      : "Files are not allowed.";
  }
  return `You can ${action} up to ${maxFiles} file${maxFiles === 1 ? "" : "s"}.`;
}
