const UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/** A short human size for backup file and archive totals. */
export const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  let digits = value >= 100 || unitIndex === 0 ? 0 : 1;
  if (Number(value.toFixed(digits)) >= 1024 && unitIndex < UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
    digits = value >= 100 || unitIndex === 0 ? 0 : 1;
  }
  return `${value.toFixed(digits)} ${UNITS[unitIndex]}`;
};
