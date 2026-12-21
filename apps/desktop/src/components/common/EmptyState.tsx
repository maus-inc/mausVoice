import { Button } from "@mui/material";
import type { ReactNode } from "react";
import { StateMessage } from "./StateMessage";

export type EmptyStateAction = {
  label: ReactNode;
  onClick: () => void;
};

export type EmptyStateProps = {
  title: ReactNode;
  description?: ReactNode;
  action?: EmptyStateAction;
};

/**
 * The settled, successful, zero-content state of a surface: it says why the
 * surface is empty and offers the one action that fills it. Loading and
 * failure keep their own components (`loadingState`, `ListLoadErrorState`),
 * because a skeleton and a retry answer different questions.
 */
export const EmptyState = ({ title, description, action }: EmptyStateProps) => (
  <StateMessage
    data-empty-state=""
    title={title}
    description={description}
    action={
      action ? (
        <Button variant="contained" onClick={action.onClick} sx={{ mt: 0.5 }}>
          {action.label}
        </Button>
      ) : undefined
    }
  />
);
