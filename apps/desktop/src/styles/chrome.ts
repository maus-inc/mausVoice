/**
 * The silver/ink chrome accent for the current scheme.
 *
 * Read through the theme rather than picked from `accent` by hand, so a scheme
 * flip follows the token instead of a second copy of the same decision.
 */
export const chromeInk = (theme: {
  vars?: { palette?: { chrome?: string } };
  palette: { chrome: string };
}): string => theme.vars?.palette?.chrome ?? theme.palette.chrome;
