import { Button } from "@mui/material";
import type { ReactNode } from "react";
import { StateMessage } from "./StateMessage";

export type EmptyStateAction = {
  label: ReactNode;
  onClick: () => void;
  /** Quieter when the page header already carries the contained primary. */
  variant?: "contained" | "outlined";
};

export type EmptyStateProps = {
  title: ReactNode;
  description?: ReactNode;
  action?: EmptyStateAction;
};

/**
 * The settled, successful, zero-content state of a surface: it says why the
 * surface is empty and offers the one action that fills it. Loading and
 * failure stay on their own paths, the `loadingState` prop and
 * `ListLoadErrorState`, because a skeleton and a retry answer other questions.
 */
export const EmptyState = ({ title, description, action }: EmptyStateProps) => (
  <StateMessage
    data-empty-state=""
    title={title}
    description={description}
    action={
      action ? (
        <Button
          variant={action.variant ?? "contained"}
          onClick={action.onClick}
          sx={{ mt: 0.5 }}
        >
          {action.label}
        </Button>
      ) : undefined
    }
  />
);
