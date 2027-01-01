/** Select evenly spaced samples including the endpoints of a time grid. */
export const uniformFrameIndices = (frames, count) => {
  if (frames <= 1 || count <= 1) return [0];
  return [...new Set(Array.from(
    { length: count },
    (_, index) => Math.round((index * (frames - 1)) / (count - 1)),
  ))];
};

/**
 * Select a frame while the caption is visible. Browser subtitle actions persist
 * until the next subtitle; native pill segments supply an explicit exclusive end
 * because their captions can stop before a blank capture tail.
 */
export const subtitleSampleFrame = (subtitle, nextStart, totalFrames) => {
  const end = Math.min(
    nextStart,
    totalFrames,
    Number.isFinite(subtitle.captionEndFrame)
      ? subtitle.captionEndFrame
      : totalFrames,
  );
  const start = subtitle.startFrame;
  if (end <= start + 2) return start;
  const afterTransition = start + 2;
  return Math.min(end - 1, afterTransition + Math.floor((end - afterTransition) / 2));
};
