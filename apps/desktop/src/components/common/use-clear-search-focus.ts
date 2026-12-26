import { useCallback, type RefObject } from "react";

/**
 * The control that clears a search sits inside the results it removes, so
 * activating it unmounts the focused element and drops a keyboard user on the
 * document body. Clear the query and hand focus back to the field that stays.
 */
export const useClearSearchFocus = (
  setQuery: (value: string) => void,
  field: RefObject<HTMLInputElement | null>,
  onClear?: () => void,
) =>
  useCallback(() => {
    onClear?.();
    setQuery("");
    field.current?.focus();
  }, [field, onClear, setQuery]);
