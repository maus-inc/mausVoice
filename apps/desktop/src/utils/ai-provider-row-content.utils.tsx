import { Box } from "@mui/material";
import { FormattedMessage } from "react-intl";
import type { ReactNode } from "react";
import type { AiProviderSummary } from "./ai-provider-summary.utils";

/**
 * Everything one provider row says, decided in one place.
 *
 * The parts are one decision because they answer one question between them:
 * which provider does this task, and can it run. Split across the title, a
 * chip and a description, they drifted into saying "Not configured" twice on
 * one row. The rule that keeps them apart is that the title carries the answer
 * and the chip carries the credential's condition, so a state with no
 * credential has no chip.
 *
 * It lives here rather than in the page so the preview can render the real row
 * in every state instead of a second copy of this copy, and so the state to
 * words mapping is a pure function with its own tests.
 */
export type ProviderRowContent = {
  /** The row's title: the provider, or the state when there is no provider. */
  title: ReactNode;
  /** What the task is, or which saved key answers for it. */
  description: ReactNode;
};

const NOT_CONFIGURED_TITLE = (
  <FormattedMessage defaultMessage="Not configured" />
);

export const providerRowContent = (
  summary: AiProviderSummary,
  task: string,
): ProviderRowContent => {
  switch (summary.kind) {
    case "loading":
      // The key list decides what this row can say, so until it arrives the
      // row states only the task it configures. Claiming Not configured here
      // would flash a wrong answer at every launch.
      return { title: task, description: null };
    case "not-configured":
      return {
        title: NOT_CONFIGURED_TITLE,
        description: (
          <FormattedMessage
            defaultMessage="{task}, which needs a provider before it can run."
            values={{ task }}
          />
        ),
      };
    case "local":
      return {
        title: <FormattedMessage defaultMessage="On this computer" />,
        description: (
          <FormattedMessage
            defaultMessage="{task} runs on this computer, with no API key."
            values={{ task }}
          />
        ),
      };
    case "off":
      return {
        title: <FormattedMessage defaultMessage="Off" />,
        description: (
          <FormattedMessage defaultMessage="AI post processing is off. Built-in styles still run on this device; custom styles need AI post processing." />
        ),
      };
    case "missing-key":
      return {
        title: NOT_CONFIGURED_TITLE,
        description: (
          <FormattedMessage
            defaultMessage="{task} points at a saved key that no longer exists. Choose another one."
            values={{ task }}
          />
        ),
      };
    case "unknown-provider":
      return {
        title: <FormattedMessage defaultMessage="Unsupported provider" />,
        description: (
          <FormattedMessage
            defaultMessage="{task} uses a provider this version of mausVoice does not know. Choose another one."
            values={{ task }}
          />
        ),
      };
    case "needs-setup":
      // The title names the provider, because the provider is right; the
      // description names the one thing still missing. It is not a credential
      // problem, so it does not say "choose another key".
      return {
        title: summary.providerName ?? NOT_CONFIGURED_TITLE,
        description: (
          <FormattedMessage
            defaultMessage="{provider} needs a model for this task before it can run. Choose one in the dialog."
            values={{ provider: summary.providerName }}
          />
        ),
      };
    case "unsupported-for-task":
      // The row names the provider, because the provider is what the person
      // picked and it is the thing they have to change. The description says
      // what this task does instead, in the same shape as the missing-key row:
      // the title names the problem, the sentence names the repair.
      return {
        title: summary.providerName ?? NOT_CONFIGURED_TITLE,
        description: (
          <FormattedMessage
            defaultMessage="{provider} cannot do this task. {task} needs a provider that can. Choose another one."
            values={{ provider: summary.providerName, task }}
          />
        ),
      };
    case "needs-reentry":
    case "needs-attention":
    case "configured":
      // The saved key's name is written by whoever saved it, so it can already
      // end in "key" ("Groq key") and a possessive sentence around it reads
      // "with the Groq key key". Named after the task, then the key on its own
      // with the same middot the key cards use between a provider and its
      // detail.
      return {
        title: summary.providerName ?? NOT_CONFIGURED_TITLE,
        description: (
          <>
            {task} {" · "}
            <Box component="span" sx={{ color: "text.primary" }}>
              {summary.apiKey.name}
            </Box>
          </>
        ),
      };
  }
};
