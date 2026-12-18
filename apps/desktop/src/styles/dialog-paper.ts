import type { Theme } from "@mui/material/styles";
import { hairline, premiumSurface } from "./shadows";

export const dialogPaperSx = (theme: Theme) => ({
  backgroundColor: theme.vars.palette.level1,
  backgroundImage: "none",
  borderRadius: `${theme.shape.borderRadius}px`,
  boxShadow: premiumSurface.light.hover,
  border: hairline.light(),
  ...theme.applyStyles("dark", {
    boxShadow: premiumSurface.dark.hover,
    border: hairline.dark(),
  }),
});
