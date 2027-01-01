import { Box } from "@mui/material";
import { useComposerBarLift } from "../../styles/use-composer-bar-lift";
import { ChatPromptBox } from "./ChatPromptBox";

type ChatComposerBarProps = {
  conversationId: string;
  running: boolean;
  onSend: () => void;
};

/**
 * The bar that owns the composer's bottom padding. It publishes its own height
 * as the tip lift, so the reservation follows the responsive padding rather
 * than the composer inside it.
 */
export const ChatComposerBar = ({
  conversationId,
  running,
  onSend,
}: ChatComposerBarProps) => {
  const setBar = useComposerBarLift();

  return (
    <Box ref={setBar} sx={{ px: 2, pb: 2 }}>
      <ChatPromptBox
        key={conversationId}
        conversationId={conversationId}
        running={running}
        onSend={onSend}
      />
    </Box>
  );
};
