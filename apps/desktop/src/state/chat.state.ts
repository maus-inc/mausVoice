import { ActionStatus } from "../types/state.types";

export type ChatState = {
  conversationIds: string[];
  status: ActionStatus;
  messageLoadStatusByConversationId: Record<string, ActionStatus>;
};

export const INITIAL_CHAT_STATE: ChatState = {
  conversationIds: [],
  status: "idle",
  messageLoadStatusByConversationId: {},
};
