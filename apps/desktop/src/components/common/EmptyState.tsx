import { Button } from "@mui/material";
import type { ReactNode } from "react";
import { StateMessage, type StateMessageDensity } from "./StateMessage";

export type EmptyStateAction = {
  label: ReactNode;
  onClick: () => void;
  /** Quieter when the page header already carries the contained primary. */
  variant?: "contained" | "outlined";
  /** Leading glyph, for the same add or import mark the header control uses. */
  icon?: ReactNode;
};

export type EmptyStateProps = {
  /** The figure that previews this surface. Omitted by inline notes. */
  art?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: EmptyStateAction;
  /**
   * `page` when the state replaces a routed body. `compact` for a section
   * inside a page, where the section's own heading already ranks above it.
   */
  density?: StateMessageDensity;
};

/**
 * The settled, successful, zero-content state of a surface: it says why the
 * surface is empty and, when the page header does not already carry that
 * primary, offers the one action that fills it. Loading and failure stay on
 * their own paths, the `loadingState` prop and `ListLoadErrorState`, because a
 * skeleton and a retry answer other questions.
 */
export const EmptyState = ({
  art,
  title,
  description,
  action,
  density,
}: EmptyStateProps) => (
  <StateMessage
    data-empty-state=""
    art={art}
    title={title}
    description={description}
    density={density}
    action={
      action ? (
        <Button
          variant={action.variant ?? "contained"}
          startIcon={action.icon}
          data-state-action=""
          onClick={action.onClick}
          sx={{ mt: 0.5 }}
        >
          {action.label}
        </Button>
      ) : undefined
    }
  />
);
