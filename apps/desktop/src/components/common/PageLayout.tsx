import { Stack } from "@mui/material";
import { TitleBar } from "../root/TitleBar";
import { APP_CONTENT_ID } from "../../styles/layers";
import { ScrollArea } from "./ScrollArea";

export type PageLayoutProps = {
  header: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
};

export const PageLayout = ({ header, footer, children }: PageLayoutProps) => (
  <Stack
    sx={{
      width: "100%",
      height: "100%",
      overflow: "hidden",
      bgcolor: "level0",
    }}
  >
    <TitleBar />

    <Stack id={APP_CONTENT_ID} sx={{ flexGrow: 1, minHeight: 0 }}>
      <Stack
        sx={{
          flexShrink: 0,
          px: { xs: 0.5, sm: 1 },
          pt: 0.5,
        }}
      >
        {header}
      </Stack>

      <ScrollArea
        sx={{ flexGrow: 1 }}
        viewportSx={{ display: "flex", flexDirection: "column" }}
      >
        {children}
        {footer}
      </ScrollArea>
    </Stack>
  </Stack>
);
