export type FormatSizeOptions = {
  /** Whole units below a gigabyte, matching the catalogue's download sizes. */
  compact?: boolean;
};

export const formatSize = (
  bytes: number | undefined,
  { compact = false }: FormatSizeOptions = {},
) => {
  if (!Number.isFinite(bytes)) {
    return "0 B";
  }
  const value = Number(bytes);
  if (value < 1024) {
    return `${value.toFixed(0)} B`;
  }
  const kilobytes = value / 1024;
  if (kilobytes < 1024) {
    return compact
      ? `${kilobytes.toFixed(0)} KB`
      : `${kilobytes.toFixed(1)} KB`;
  }
  const megabytes = kilobytes / 1024;
  if (megabytes < 1024) {
    return compact
      ? `${megabytes.toFixed(0)} MB`
      : `${megabytes.toFixed(2)} MB`;
  }
  const gigabytes = megabytes / 1024;
  return `${gigabytes.toFixed(2)} GB`;
};

type DateInput = string | number | null | undefined;

const toValidDate = (value: DateInput): Date | null => {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

/**
 * Formats a date as a medium-length date (for example "Nov 13, 2026").
 * Returns `null` for an empty or unparseable value so callers can skip rendering.
 */
export const formatMediumDate = (
  value: string | number | null | undefined,
): string | null => {
  const parsed = toValidDate(value);
  return parsed
    ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(parsed)
    : null;
};

/**
 * Formats a date as a medium-length date and short time (for example
 * "Nov 13, 2026, 8:09 PM"). Returns `null` for an empty or unparseable value.
 */
export const formatMediumDateTime = (
  value: string | number | null | undefined,
): string | null => {
  const parsed = toValidDate(value);
  return parsed
    ? new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(parsed)
    : null;
};
