export const dialogAccessibleTitle = (dialog: HTMLElement): string => {
  const references = (dialog.getAttribute("aria-labelledby") ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (references.length === 0) {
    throw new Error("Dialog must reference its rendered title");
  }

  const titles = references.map((id) => document.getElementById(id));
  if (titles.some((title) => !title || !dialog.contains(title))) {
    throw new Error("Dialog title reference must resolve inside the dialog");
  }

  const name = titles
    .map((title) => title?.textContent?.trim() ?? "")
    .filter(Boolean)
    .join(" ");
  if (!name) throw new Error("Dialog title must contain visible text");
  return name;
};
