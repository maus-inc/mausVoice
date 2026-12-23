import { AnimatePresence, motion } from "framer-motion";
import { duration, easeOutQuint } from "../../styles/motion";

export const AnimatedStatusSwap = ({
  swapKey,
  reducedMotion,
  yOffset = 4,
  seconds = duration.fast,
  children,
}: {
  swapKey: string;
  reducedMotion: boolean;
  yOffset?: number;
  seconds?: number;
  children: React.ReactNode;
}) => (
  <AnimatePresence mode="wait" initial={false}>
    <motion.div
      key={swapKey}
      initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: yOffset }}
      animate={{ opacity: 1, y: 0 }}
      exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -yOffset }}
      transition={{
        duration: reducedMotion ? 0.08 : seconds,
        ease: easeOutQuint,
      }}
    >
      {children}
    </motion.div>
  </AnimatePresence>
);
