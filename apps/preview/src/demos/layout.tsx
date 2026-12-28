/** Layout + window-chrome demos — all real components. */
import { History, MicNoneOutlined } from "@mui/icons-material";
import { Box, Button, Stack, Switch, Typography } from "@mui/material";
import { useState } from "react";
import { FadingScrollArea } from "@desktop/components/common/FadingScrollArea";
import { EmptyState } from "@desktop/components/common/EmptyState";
import {
  EmptyStateArt,
  type EmptyStateArtVariant,
} from "@desktop/components/common/empty-state-art";
import { ListLoadErrorState } from "@desktop/components/common/ListLoadErrorState";
import { ListTile } from "@desktop/components/common/ListTile";
import { PageLayout } from "@desktop/components/common/PageLayout";
import { ScrollListPage } from "@desktop/components/common/ScrollListPage";
import { Section } from "@desktop/components/common/Section";
import { SettingSection } from "@desktop/components/common/SettingSection";
import { StateMessage } from "@desktop/components/common/StateMessage";
import { SplitLayout } from "@desktop/components/common/SplitLayout";
import { TitleBar } from "@desktop/components/root/TitleBar";
import { ThemeModeToggle } from "@desktop/components/root/ThemeModeToggle";
import { WindowResizeHandles } from "@desktop/components/root/WindowResizeHandles";
import { DemoSection, Matrix, State, TryIt } from "../components/demo-ui";

export const LayoutDemo = () => {
  const [enabled, setEnabled] = useState(true);
  const [items, setItems] = useState(() =>
    Array.from({ length: 12 }, (_, i) => `Item ${i + 1}`),
  );
  return (
    <>
      <DemoSection
        title="SettingSection"
        hint="Row: space-between; title body1/600, description body2 secondary (or rich descriptionSlot)."
      >
        <Matrix>
          <State label="default" wide>
            <Box sx={{ width: "100%", maxWidth: 560 }}>
              <SettingSection
                title="Automatic gain"
                description="Normalize input volume across microphones."
                action={
                  <Switch
                    defaultChecked
                    slotProps={{ input: { "aria-label": "Automatic gain" } }}
                  />
                }
              />
            </Box>
          </State>
          <State label="descriptionSlot">
            <Box sx={{ width: "100%" }}>
              <SettingSection
                title="Devices"
                descriptionSlot={
                  <Typography variant="bodySmall" color="warning.main">
                    1 device unavailable
                  </Typography>
                }
                action={<Button variant="text">Manage</Button>}
              />
            </Box>
          </State>
        </Matrix>
      </DemoSection>
      <DemoSection
        title="Section"
        hint="h6 bold header + optional checkbox toggle + body2 description; blocked renders at 30% opacity behind a not-allowed tooltip veil."
      >
        <Matrix>
          <State label="enabled toggle" wide>
            <Box sx={{ width: "100%" }}>
              <Section
                title="Post-processing"
                description="Clean up transcripts with a local model."
                enabled={enabled}
                onToggleEnable={() => setEnabled((v) => !v)}
              >
                <Typography variant="bodySmall">
                  Child controls go here.
                </Typography>
              </Section>
            </Box>
          </State>
          <State label="blocked">
            <Box sx={{ width: "100%" }}>
              <Section
                title="Cloud sync"
                description="Pro feature."
                blocked
                blockedReason="Requires Pro"
              >
                <Typography variant="bodySmall">Hidden.</Typography>
              </Section>
            </Box>
          </State>
        </Matrix>
      </DemoSection>
      <DemoSection
        title="FadingScrollArea"
        hint="Scroll viewport with top/bottom fade masks (fadeHeight)."
      >
        <Matrix>
          <State label="default">
            <FadingScrollArea sx={{ height: 160, width: 240 }}>
              {Array.from({ length: 20 }, (_, i) => (
                <Typography key={i} variant="bodySmall" sx={{ py: 0.5 }}>
                  Line {i + 1} — scroll to see the fades
                </Typography>
              ))}
            </FadingScrollArea>
          </State>
        </Matrix>
      </DemoSection>
      <DemoSection
        title="SplitLayout"
        hint="Weighted columns; zero-weight panes unmount (stay mounted once shown)."
      >
        <Matrix>
          <State label="weights [1, 2]" wide>
            <Box sx={{ width: "100%" }}>
              <SplitLayout weights={[1, 2]}>
                <Box sx={{ p: 2, backgroundColor: "level2", borderRadius: 2 }}>
                  Pane A
                </Box>
                <Box sx={{ p: 2, backgroundColor: "level2", borderRadius: 2 }}>
                  Pane B (2×)
                </Box>
              </SplitLayout>
            </Box>
          </State>
        </Matrix>
      </DemoSection>
      <DemoSection
        title="EmptyStateArt"
        hint="The figure a settled empty state leads with: a hairline preview of the surface the person is about to fill, one per empty surface. Strokes draw on once, staggered, then stop, because a loop longer than five seconds would need a pause control (WCAG 2.2.2). It is decorative, so it is aria-hidden and the heading beside it carries the message. Reduced motion renders it already drawn."
      >
        <Matrix>
          {(
            [
              "history",
              "dictionary",
              "styles",
              "apps",
              "keys",
              "chat",
            ] as EmptyStateArtVariant[]
          ).map((variant) => (
            <State key={variant} label={variant}>
              <EmptyStateArt variant={variant} />
            </State>
          ))}
        </Matrix>
        <Matrix>
          <State label="page" wide>
            <EmptyState
              art={<EmptyStateArt variant="history" />}
              title="No transcriptions yet."
              description="Dictate something, or import an audio file to get started."
            />
          </State>
          <State label="compact section" wide>
            <EmptyState
              density="compact"
              art={<EmptyStateArt variant="history" />}
              title="No transcriptions yet."
              description="Dictate something, and it will appear here."
              action={{
                label: "Open history",
                onClick: () => undefined,
                variant: "outlined",
              }}
            />
          </State>
        </Matrix>
      </DemoSection>
      <DemoSection
        title="ScrollListPage"
        hint="List template: header (title/action/subtitle, maxWidth sm) + items + a required emptyState + infinite onLoadMore. Used by Apps, Dictionary, Styling, Transcriptions. A settled empty surface uses EmptyState, a failed read uses ListLoadErrorState; both draw the shared StateMessage frame, and both pass density=compact in a narrow rail so the title drops from h2 to a body2 paragraph. An empty state offers a button only when the page header does not already carry that action, and the button takes the same leading icon as its header twin."
      >
        <Matrix>
          <State label="default" wide>
            <Box
              sx={{
                height: 320,
                width: "100%",
                overflow: "hidden",
                borderRadius: 2,
              }}
            >
              <ScrollListPage
                title="Transcriptions"
                subtitle={`${items.length} items`}
                action={<Button variant="contained">New</Button>}
                items={items}
                renderItem={(item) => (
                  <ListTile
                    leading={<MicNoneOutlined />}
                    title={item}
                    subtitle="English · 2 min"
                  />
                )}
                hasMore={items.length < 30}
                onLoadMore={() =>
                  setItems((prev) => [
                    ...prev,
                    ...Array.from(
                      { length: 6 },
                      (_, i) => `Item ${prev.length + i + 1}`,
                    ),
                  ])
                }
                emptyState={
                  <EmptyState
                    title="No items"
                    description="Rows you add appear here."
                  />
                }
              />
            </Box>
          </State>
          <State label="empty">
            <Box sx={{ height: 400, width: "100%", overflow: "hidden" }}>
              <ScrollListPage
                title="Empty list"
                subtitle="Nothing has been added yet"
                items={[]}
                renderItem={(item: string) => <Typography>{item}</Typography>}
                emptyState={
                  <EmptyState
                    title="No items yet"
                    description="Add one to see it listed here."
                    action={{ label: "Add an item", onClick: () => undefined }}
                  />
                }
              />
            </Box>
          </State>
          <State label="rail density">
            <Box
              sx={{
                width: 232,
                height: 320,
                display: "flex",
                flexDirection: "column",
                justifyContent: "center",
                border: 1,
                borderColor: "divider",
                borderRadius: 2,
              }}
            >
              <StateMessage
                density="compact"
                title="No conversations yet"
                description="Start one with New Thread above."
              />
            </Box>
          </State>
          <State label="load error">
            <Box sx={{ height: 400, width: "100%", overflow: "hidden" }}>
              <ScrollListPage
                title="Failed list"
                items={[]}
                renderItem={(item: string) => <Typography>{item}</Typography>}
                emptyState={
                  <ListLoadErrorState
                    title="Couldn't load your items."
                    onRetry={() => undefined}
                  />
                }
              />
            </Box>
          </State>
        </Matrix>
      </DemoSection>
      <DemoSection
        title="PageLayout"
        hint="App shell: TitleBar + header slot + scroll content + footer. Renders the real TitleBar (drag region no-ops outside Tauri)."
      >
        <Matrix>
          <State label="default" wide>
            <Box
              sx={{
                height: 300,
                width: "100%",
                borderRadius: 2,
                overflow: "hidden",
              }}
            >
              <PageLayout
                header={
                  <Typography variant="titleSmall" sx={{ px: 2 }}>
                    Header slot
                  </Typography>
                }
              >
                <Typography variant="bodySmall" sx={{ p: 2 }}>
                  Content scrolls here.
                </Typography>
              </PageLayout>
            </Box>
          </State>
        </Matrix>
      </DemoSection>
    </>
  );
};

export const TitlebarDemo = () => (
  <>
    <DemoSection
      title="TitleBar (real, Tauri-guarded)"
      hint="Platform chrome from titleBarChrome(): Windows paints flush full-height caption cells with custom SVG glyphs, macOS reserves the native traffic lights' inset, Linux leaves the frame to the window manager. The preview reports macOS; override the platform through the capture harness to inspect the others."
    >
      <TryIt>
        open the theme menu (left) — it drives the real MUI color scheme.
      </TryIt>
      <Matrix>
        <State label="default" wide>
          <Box
            sx={{
              width: "100%",
              borderRadius: 2,
              overflow: "hidden",
              border: "1px solid",
              borderColor: "divider",
            }}
          >
            <TitleBar />
            <Box sx={{ p: 2 }}>
              <Typography variant="bodySmall" color="text.secondary">
                Window content below the bar.
              </Typography>
            </Box>
          </Box>
        </State>
        <State label="minimum window width (800px — wordmark kept)" wide>
          <Box
            sx={{
              width: "100%",
              maxWidth: 800,
              borderRadius: 2,
              overflow: "hidden",
              border: "1px solid",
              borderColor: "divider",
            }}
          >
            <TitleBar />
          </Box>
        </State>
        <State label="constrained (295px — ellipsis before hiding)" wide>
          <Box
            sx={{
              width: 295,
              maxWidth: "100%",
              borderRadius: 2,
              overflow: "hidden",
              border: "1px solid",
              borderColor: "divider",
            }}
          >
            <TitleBar />
          </Box>
        </State>
      </Matrix>
    </DemoSection>
    <DemoSection
      title="ThemeModeToggle"
      hint="28×28, radius 12, morphing sun/moon/monitor, 150ms transitions; menu lists Light/Dark/System with check."
    >
      <Matrix>
        <State label="default">
          <ThemeModeToggle />
          <Typography variant="bodySmall" color="text.secondary">
            click to open the scheme menu
          </Typography>
        </State>
      </Matrix>
    </DemoSection>
    <DemoSection
      title="WindowResizeHandles"
      hint="Eight invisible edge/corner grips for the frameless window. They render only on a native Windows host, where the OS frame is ours. macOS and Linux keep their native frame, and this preview renders none because no native window sits behind it."
    >
      <Matrix>
        <State label="mounted (invisible)" wide>
          <Box sx={{ position: "relative", height: 80 }}>
            <WindowResizeHandles />
            <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
              <History fontSize="small" />
              <Typography variant="bodySmall" color="text.secondary">
                Handles are transparent by design; they only exist to catch edge
                drags where the window is frameless.
              </Typography>
            </Stack>
          </Box>
        </State>
      </Matrix>
    </DemoSection>
  </>
);
