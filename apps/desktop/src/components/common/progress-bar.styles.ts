/**
 * The 6px pill progress bar shared by the setup checklist and the voice
 * activation setup step. Height and radius are one decision: a 6px bar with a
 * 3px radius reads as a pill, and two bars that disagree read as two systems.
 */
export const progressBarSx = { height: 6, borderRadius: 3 } as const;
