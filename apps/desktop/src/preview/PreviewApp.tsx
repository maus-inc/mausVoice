import { RouterProvider } from "react-router-dom";
import { appRouterFuture, createAppRouter } from "../router";
import { registerAppNavigation } from "../utils/app-navigation";
import { PreviewRoot } from "./PreviewRoot";

// The route tree itself is the same production tree. Only its root composition
// changes, so visual work stays meaningful for the desktop application.
const previewRouter = createAppRouter(<PreviewRoot />);
registerAppNavigation((path) => previewRouter.navigate(path));

export const PreviewApp = () => (
  <RouterProvider router={previewRouter} future={appRouterFuture} />
);
