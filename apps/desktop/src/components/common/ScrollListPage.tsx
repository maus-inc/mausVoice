import {
  Box,
  Button,
  Container,
  Stack,
  Typography,
  type ContainerProps,
  type SxProps,
  type Theme,
} from "@mui/material";
import type { ReactNode } from "react";
import { FormattedMessage } from "react-intl";
import { containerQuery } from "../../styles/viewport";
import { CollapsingHeaderPage } from "./CollapsingHeaderPage";
import { tipStackInsetPadding } from "../../styles/tip-stack-inset";
import { ScrollArea } from "./ScrollArea";

export type ScrollListPageProps<Item> = {
  title: ReactNode;
  action?: ReactNode;
  wrapHeaderAction?: boolean;
  subtitle?: ReactNode;
  items: readonly Item[];
  renderItem: (item: Item, index: number) => ReactNode;
  computeItemKey?: (item: Item, index: number) => string | number;
  headerMaxWidth?: ContainerProps["maxWidth"];
  contentMaxWidth?: ContainerProps["maxWidth"];
  itemWrapperSx?: SxProps<Theme>;
  itemContainerSx?: SxProps<Theme>;
  /**
   * Required: a page with no rows must say why it has none. The generic filler
   * this used to fall back to told the person nothing and named no action.
   */
  emptyState: ReactNode;
  /**
   * True only while the initial load is in flight and no settled rows exist yet.
   * Callers with cached rows must pass `false` on background refresh so the list
   * never re-skeletons over data the user already has (#406 §4).
   */
  loading?: boolean;
  /** Content-shaped skeleton rendered in the list slot while `loading` is true. */
  loadingState?: ReactNode;
  hasMore?: boolean;
  onLoadMore?: () => void;
};

const pageSx: SxProps<Theme> = {
  position: "relative",
  flexGrow: 1,
  display: "flex",
  flexDirection: "column",
  height: "100%",
  overflow: "hidden",
};

/**
 * A list with nothing in it keeps its full header: there is no row to scroll
 * under it, so a caption that shrinks would only make the empty message look
 * like it had pushed the title away.
 */
const EmptyScrollListView = ({
  title,
  action,
  wrapHeaderAction,
  subtitle,
  headerMaxWidth,
  contentMaxWidth,
  loading = false,
  loadingState,
  emptyState,
}: {
  title: ReactNode;
  action?: ReactNode;
  wrapHeaderAction?: boolean;
  subtitle?: ReactNode;
  headerMaxWidth: ContainerProps["maxWidth"];
  contentMaxWidth: ContainerProps["maxWidth"];
  loading?: boolean;
  loadingState?: ReactNode;
  emptyState: ReactNode;
}) => {
  const body = loading ? loadingState : emptyState;
  return (
    <>
      <Box
        sx={(theme) => ({
          pr: 2,
          // The page canvas is `level0` (PageLayout), so the sticky header
          // band must sit on the same tier or it reads as an off-colour
          // seam over the list content.
          backgroundColor:
            theme.vars?.palette.level0 ?? theme.palette.background.default,
          position: "sticky",
          top: 0,
          zIndex: theme.zIndex.appBar,
        })}
      >
        <Container
          maxWidth={headerMaxWidth}
          sx={{
            pt: 1,
            pb: 4,
            ...(wrapHeaderAction ? { containerType: "inline-size" } : {}),
          }}
        >
          <Stack spacing={1.5}>
            <Stack
              direction="row"
              spacing={2}
              useFlexGap={wrapHeaderAction}
              sx={{
                alignItems: "flex-start",
                justifyContent: "space-between",
                ...(wrapHeaderAction
                  ? {
                      [containerQuery(460)]: {
                        flexDirection: "column",
                      },
                    }
                  : {}),
              }}
            >
              <Typography
                variant="h4"
                component="h1"
                sx={{
                  fontWeight: 700,
                }}
              >
                {title}
              </Typography>
              {action}
            </Stack>
            {subtitle ? (
              <Typography
                variant="subtitle1"
                component="div"
                sx={{
                  color: "text.secondary",
                }}
              >
                {subtitle}
              </Typography>
            ) : null}
          </Stack>
        </Container>
      </Box>
      <ScrollArea
        sx={{ flex: 1 }}
        viewportSx={{
          display: "flex",
          // Rows, their skeleton, and the settled message share one start line
          // under the header. Centering the settled message moved it a few
          // hundred pixels down, so the page jumped when the first row arrived,
          // and the copy slid under the bottom-anchored tips and toasts.
          alignItems: "flex-start",
          justifyContent: "center",
        }}
      >
        <Container
          maxWidth={contentMaxWidth}
          sx={{ pt: 3, ...tipStackInsetPadding(64) }}
        >
          {body}
        </Container>
      </ScrollArea>
    </>
  );
};

/**
 * A titled list page whose caption title shrinks and sticks to the top as the
 * rows scroll under it. The collapsing mechanism is `CollapsingHeaderPage`;
 * this component adds the list concerns: a row per item in a centred column,
 * an empty or loading state, and a pager.
 */
export function ScrollListPage<Item>({
  title,
  action,
  wrapHeaderAction,
  subtitle,
  items,
  renderItem,
  computeItemKey,
  headerMaxWidth = "sm",
  contentMaxWidth = "sm",
  itemWrapperSx,
  itemContainerSx,
  emptyState,
  loading,
  loadingState,
  hasMore,
  onLoadMore,
}: ScrollListPageProps<Item>) {
  if (items.length === 0) {
    return (
      <Box data-scroll-list-page="" sx={pageSx}>
        <EmptyScrollListView
          title={title}
          action={action}
          wrapHeaderAction={wrapHeaderAction}
          subtitle={subtitle}
          headerMaxWidth={headerMaxWidth}
          contentMaxWidth={contentMaxWidth}
          loading={loading}
          loadingState={loadingState}
          emptyState={emptyState}
        />
      </Box>
    );
  }

  return (
    <CollapsingHeaderPage
      data-scroll-list-page=""
      title={title}
      subtitle={subtitle}
      action={action}
      wrapHeaderAction={wrapHeaderAction}
      headerContainerProps={{ maxWidth: headerMaxWidth }}
    >
      {items.map((item, index) => (
        <Container
          key={computeItemKey ? computeItemKey(item, index) : index}
          maxWidth={contentMaxWidth}
          sx={itemContainerSx}
        >
          <Box sx={itemWrapperSx}>{renderItem(item, index)}</Box>
        </Container>
      ))}
      {hasMore && (
        <Container maxWidth={contentMaxWidth}>
          <Box sx={{ display: "flex", justifyContent: "center", py: 3 }}>
            <Button variant="text" onClick={() => onLoadMore?.()}>
              <FormattedMessage defaultMessage="Show more" />
            </Button>
          </Box>
        </Container>
      )}
      <Box sx={{ height: 32 }} />
    </CollapsingHeaderPage>
  );
}
