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
import { CollapsingHeaderPage } from "./CollapsingHeaderPage";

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
  emptyState?: ReactNode;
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
  emptyState?: ReactNode;
}) => {
  const body = loading
    ? loadingState
    : emptyState || (
        <Stack
          spacing={1}
          sx={{
            alignItems: "center",
          }}
        >
          <Typography
            variant="h6"
            component="h2"
            sx={{
              color: "text.secondary",
            }}
          >
            <FormattedMessage defaultMessage="It's quiet in here" />
          </Typography>
          <Typography
            variant="body2"
            sx={{
              color: "text.secondary",
            }}
          >
            <FormattedMessage defaultMessage="There are no items to display." />
          </Typography>
        </Stack>
      );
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
                      "@container (max-width: 460px)": {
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
      <Box
        sx={{
          flex: 1,
          display: "flex",
          // A skeleton stands in for rows that start under the header, so it
          // sits at the top of the list region; only a settled empty message
          // centers itself in the viewport.
          alignItems: loading ? "flex-start" : "center",
          justifyContent: "center",
          overflow: "auto",
        }}
      >
        {/* Auto margins center content when it fits and collapse to zero when it overflows. */}
        <Container
          maxWidth={contentMaxWidth}
          sx={{ pb: 8, my: loading ? 0 : "auto" }}
        >
          {body}
        </Container>
      </Box>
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
