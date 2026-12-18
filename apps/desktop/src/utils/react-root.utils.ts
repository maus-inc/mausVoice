import type { Root } from "react-dom/client";
import ReactDOM from "react-dom/client";

type ReactRootHost = {
  _reactRoot?: Root;
};

// HMR can evaluate an entry module twice. Keeping the root on the host element
// reuses it instead of mounting a second tree.
export const getOrCreateReactRoot = (element: HTMLElement): Root => {
  const host = element as unknown as ReactRootHost;
  const root = host._reactRoot ?? ReactDOM.createRoot(element);
  host._reactRoot = root;
  return root;
};
