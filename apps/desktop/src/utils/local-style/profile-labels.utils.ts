const fold = (label: string): string => label.trim().toLowerCase();

/**
 * Labels for the profile picker, one per custom name.
 *
 * A name that collides with a label already handed out takes the suffix the
 * caller formats, and a name that collides with that suffix keeps asking, so no
 * two options read the same. Comparison is trimmed and case folded, because a
 * person compares the labels they can see. `formatSuffix` must return a
 * different label for each attempt, which every numbered form does.
 */
export const uniqueProfileLabels = (
  reservedLabels: ReadonlyArray<string>,
  customNames: ReadonlyArray<string>,
  formatSuffix: (name: string, attempt: number) => string,
): string[] => {
  const used = new Set(reservedLabels.map(fold));
  return customNames.map((rawName) => {
    const name = rawName.trim();
    let attempt = 0;
    let label = name;
    while (used.has(fold(label))) {
      attempt += 1;
      label = formatSuffix(name, attempt);
    }
    used.add(fold(label));
    return label;
  });
};
