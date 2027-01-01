import { useMemo, useState } from "react";
import { TIP_STACK_INSET_GAP, TIP_STACK_LIFT_VAR } from "./tip-stack-inset";
import { usePublishedCssLength } from "./use-published-css-length";

/**
 * Publishes the height of the bar that owns the composer's bottom padding as
 * the tip lift, and returns the ref that bar attaches. Measuring the composer
 * alone misses that padding, so a tip would still cover the composer's lower
 * edge.
 */
export const useComposerBarLift = (): ((
  element: HTMLDivElement | null,
) => void) => {
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const bars = useMemo(() => [bar], [bar]);
  usePublishedCssLength(TIP_STACK_LIFT_VAR, bars, TIP_STACK_INSET_GAP);
  return setBar;
};
