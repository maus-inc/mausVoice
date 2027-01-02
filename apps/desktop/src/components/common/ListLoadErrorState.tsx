import { Button } from "@mui/material";
import { ReactNode } from "react";
import { FormattedMessage } from "react-intl";
import { StateMessage, type StateMessageDensity } from "./StateMessage";
import { OVERLAY_RADIUS } from "../../styles/overlay";

type ListLoadErrorStateProps = {
  title: ReactNode;
  onRetry: () => void;
  density?: StateMessageDensity;
};

/**
 * Shared error placeholder for list pages (`ScrollListPage`) when an initial
 * repository read fails. Keeps failure states distinct from settled empty
 * states and provides an explicit retry action (#406 §4).
 */
export const ListLoadErrorState = ({
  title,
  onRetry,
  density,
}: ListLoadErrorStateProps) => (
  <StateMessage
    role="status"
    data-testid="list-load-error-state"
    density={density}
    title={title}
    description={
      <FormattedMessage defaultMessage="Try again, or restart mausVoice if the problem continues." />
    }
    action={
      <Button
        size="small"
        variant="outlined"
        onClick={onRetry}
        sx={{ textTransform: "none", borderRadius: OVERLAY_RADIUS.pill }}
      >
        <FormattedMessage defaultMessage="Try again" />
      </Button>
    }
  />
);
