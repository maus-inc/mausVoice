import type { ChatMessage, Conversation } from "@maus-inc/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../state/app.state";
import { getAppState, setAppState } from "../store";

const runAgentMock = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const getLoggerMock = vi.hoisted(() => ({
  verbose: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  // The real logger also exposes stopwatch(label, fn); mirror the
  // call-through behavior so the mock is faithful if a tested path
  // ever instruments with it. async + await keeps the returned value a
  // Promise and converts a synchronous throw inside fn into a
  // rejection, exactly like the production helper.
  stopwatch: vi.fn(async (_label: string, fn: () => Promise<unknown>) => {
    const result = await fn();
    return result;
  }),
}));
const repoMocks = vi.hoisted(() => ({
  rejectNextUpdate: false,
  rejectNextCreate: false,
  rejectNextConversationCreate: false,
  rejectNextConversationList: false,
  rejectNextDelete: false,
  rejectNextList: false,
  rejectNextMessageDelete: false,
  deferNextConversationCreate: null as
    ((conversation: Conversation) => Promise<Conversation>) | null,
  deferNextMessageList: null as
    ((conversationId: string) => Promise<ChatMessage[]>) | null,
}));
const conversationCreateSpy = vi.hoisted(() => vi.fn());
const messageListSpy = vi.hoisted(() => vi.fn());

const abortAgentLoopMock = vi.hoisted(() => vi.fn());

vi.mock("../agents", () => ({
  runAgent: runAgentMock,
  abortAgentLoop: abortAgentLoopMock,
  CHAT_AGENT_CONFIG: { agentType: "chat" },
}));

// formatMessage descriptors only carry defaultMessage until the formatjs
// babel plugin injects ids at build time, so raw react-intl throws here.
// Mirror the placeholder lookup the production build performs.
vi.mock("../i18n/intl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../i18n/intl")>();
  return {
    ...actual,
    getIntl: () => ({
      formatMessage: ({ defaultMessage }: { defaultMessage: string }) =>
        defaultMessage,
    }),
  };
});

const conversationStorage = new Map<string, Conversation>();
const messageStorage = new Map<string, ChatMessage>();

// Shared by the repos barrel and the chat message repo module. The message
// writes now live in utils/chat-message.utils, which imports the repo module
// directly, so both seams need the same fake.
const chatMessageRepoStub = () => ({
  createChatMessage: (message: ChatMessage) => {
    if (repoMocks.rejectNextCreate) {
      repoMocks.rejectNextCreate = false;
      return Promise.reject(new Error("persist rejected"));
    }
    messageStorage.set(message.id, message);
    return Promise.resolve(message);
  },
  listChatMessages: (conversationId: string) => {
    messageListSpy(conversationId);
    if (repoMocks.deferNextMessageList) {
      const custom = repoMocks.deferNextMessageList;
      repoMocks.deferNextMessageList = null;
      return custom(conversationId);
    }
    if (repoMocks.rejectNextList) {
      repoMocks.rejectNextList = false;
      repoMocks.rejectNextMessageDelete = false;
      return Promise.reject(new Error("list rejected"));
    }
    return Promise.resolve(
      [...messageStorage.values()].filter(
        (message) => message.conversationId === conversationId,
      ),
    );
  },
  updateChatMessage: (message: ChatMessage) => {
    messageStorage.set(message.id, message);
    return Promise.resolve(message);
  },
  deleteChatMessages: (ids: string[]) => {
    if (repoMocks.rejectNextMessageDelete) {
      repoMocks.rejectNextMessageDelete = false;
      return Promise.reject(new Error("message delete rejected"));
    }
    for (const id of ids) messageStorage.delete(id);
    return Promise.resolve();
  },
});

vi.mock("../repos/chat-message.repo", () => ({
  getChatMessageRepo: () => chatMessageRepoStub(),
}));

// Only the two repo methods sendChatMessage touches are faked, plus the
// deleteConversation method deleteConversation touches. Everything else
// stays out so an unexpected repo call fails loudly. Setting
// rejectNextUpdate makes the next updateConversation reject once, for the
// failure-path test.
vi.mock("../utils/log.utils", () => ({ getLogger: () => getLoggerMock }));

vi.mock("../repos", () => ({
  getConversationRepo: () => ({
    listConversations: () => {
      if (repoMocks.rejectNextConversationList) {
        repoMocks.rejectNextConversationList = false;
        return Promise.reject(new Error("conversation list rejected"));
      }
      return Promise.resolve([...conversationStorage.values()]);
    },
    createConversation: (conversation: Conversation) => {
      conversationCreateSpy(conversation);
      if (repoMocks.deferNextConversationCreate) {
        const custom = repoMocks.deferNextConversationCreate;
        repoMocks.deferNextConversationCreate = null;
        return custom(conversation).then((saved) => {
          conversationStorage.set(saved.id, saved);
          return saved;
        });
      }
      if (repoMocks.rejectNextConversationCreate) {
        repoMocks.rejectNextConversationCreate = false;
        return Promise.reject(new Error("conversation create rejected"));
      }
      conversationStorage.set(conversation.id, conversation);
      return Promise.resolve(conversation);
    },
    updateConversation: (conversation: Conversation) => {
      if (repoMocks.rejectNextUpdate) {
        repoMocks.rejectNextUpdate = false;
        return Promise.reject(new Error("update rejected"));
      }
      conversationStorage.set(conversation.id, conversation);
      return Promise.resolve(conversation);
    },
    deleteConversation: (id: string) => {
      if (repoMocks.rejectNextDelete) {
        repoMocks.rejectNextDelete = false;
        return Promise.reject(new Error("delete rejected"));
      }
      conversationStorage.delete(id);
      // Migration 063: deleting the parent cascades to its chat messages.
      for (const [key, message] of messageStorage) {
        if (message.conversationId === id) messageStorage.delete(key);
      }
      return Promise.resolve();
    },
  }),
  getChatMessageRepo: () => chatMessageRepoStub(),
}));

import {
  canReuseEmptyConversation,
  createConversation,
  deleteConversation,
  editAndResend,
  laterMessagesHaveToolActivity,
  loadChatMessages,
  loadConversations,
  requestNewConversation,
  resolveReusableEmptyConversation,
  retryAssistant,
  sendChatMessage,
} from "./chat.actions";

const baseConversation: Conversation = {
  id: "conv-1",
  title: "New conversation",
  createdAt: "2026-08-20T10:00:00.000Z",
  updatedAt: "2026-08-20T10:00:00.000Z",
};

const existingMessage: ChatMessage = {
  id: "msg-existing",
  conversationId: "conv-1",
  role: "user",
  content: "An older message",
  createdAt: "2026-08-20T10:01:00.000Z",
  metadata: null,
};

const seed = (options?: { title?: string; withExistingMessage?: boolean }) => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.conversationById[baseConversation.id] = {
    ...baseConversation,
    ...(options?.title !== undefined ? { title: options.title } : {}),
  };
  state.chat.conversationIds = ["conv-other", baseConversation.id, "conv-old"];
  state.chatMessageIdsByConversationId[baseConversation.id] = [];
  if (options?.withExistingMessage) {
    state.chatMessageById[existingMessage.id] = { ...existingMessage };
    state.chatMessageIdsByConversationId[baseConversation.id] = [
      existingMessage.id,
    ];
    messageStorage.set(existingMessage.id, { ...existingMessage });
  }
  setAppState(state, true);
};

describe("sendChatMessage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repoMocks.rejectNextUpdate = false;
    repoMocks.rejectNextCreate = false;
    repoMocks.rejectNextDelete = false;
    repoMocks.rejectNextList = false;
    repoMocks.rejectNextMessageDelete = false;
    conversationStorage.clear();
    messageStorage.clear();
    seed();
  });

  it("acknowledges persistence before generation and despite a title-write failure", async () => {
    repoMocks.rejectNextUpdate = true;
    const acknowledge = vi.fn(() => {
      expect(messageStorage.size).toBe(1);
      expect(runAgentMock).not.toHaveBeenCalled();
    });
    await sendChatMessage("conv-1", "Saved draft", acknowledge);
    expect(acknowledge).toHaveBeenCalledTimes(1);
    expect(runAgentMock).toHaveBeenCalledTimes(1);
  });
  it("does not acknowledge an unpersisted or deleted conversation's send", async () => {
    const acknowledge = vi.fn();
    repoMocks.rejectNextCreate = true;
    await expect(
      sendChatMessage("conv-1", "Draft", acknowledge),
    ).rejects.toThrow("persist rejected");
    await sendChatMessage("missing", "Draft", acknowledge);
    expect(acknowledge).not.toHaveBeenCalled();
    expect(runAgentMock).not.toHaveBeenCalled();
  });
  it("reports a skipped send through onSkipped only, never onPersisted", async () => {
    const persisted = vi.fn();
    const skipped = vi.fn();
    await sendChatMessage("missing", "Draft", persisted, skipped);
    expect(skipped).toHaveBeenCalledTimes(1);
    expect(persisted).not.toHaveBeenCalled();
    expect(runAgentMock).not.toHaveBeenCalled();
  });

  it("reports a saved send through onPersisted only, never onSkipped", async () => {
    const persisted = vi.fn();
    const skipped = vi.fn();
    await sendChatMessage("conv-1", "Saved draft", persisted, skipped);
    expect(persisted).toHaveBeenCalledTimes(1);
    expect(skipped).not.toHaveBeenCalled();
    expect(runAgentMock).toHaveBeenCalledTimes(1);
  });
  it("does not fail an already persisted send when its UI callback throws", async () => {
    const acknowledge = vi.fn(() => {
      throw new Error("UI callback failed");
    });
    await sendChatMessage("conv-1", "Saved draft", acknowledge);
    expect(acknowledge).toHaveBeenCalledTimes(1);
    expect(messageStorage.size).toBe(1);
    expect(runAgentMock).toHaveBeenCalledTimes(1);
  });

  it("names the conversation from the first message and bumps updatedAt", async () => {
    await sendChatMessage(
      "conv-1",
      "Can you help me write an email to my landlord?",
    );

    const saved = getAppState().conversationById["conv-1"];
    expect(saved?.title).toBe("Can you help me…");
    expect(new Date(saved?.updatedAt ?? 0).getTime()).toBeGreaterThan(
      new Date(baseConversation.updatedAt).getTime(),
    );

    const persisted = conversationStorage.get("conv-1");
    expect(persisted?.title).toBe("Can you help me…");

    const messages = [...messageStorage.values()];
    expect(messages).toHaveLength(1);
    expect(messages[0]?.content).toBe(
      "Can you help me write an email to my landlord?",
    );

    expect(runAgentMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the derived title on follow-up messages", async () => {
    await sendChatMessage("conv-1", "Can you help me write an email?");
    await sendChatMessage("conv-1", "Actually, make it about the heating.");

    expect(getAppState().conversationById["conv-1"]?.title).toBe(
      "Can you help me…",
    );
  });

  it("retitles legacy placeholder conversations that already have messages", async () => {
    seed({ withExistingMessage: true });

    await sendChatMessage("conv-1", "Fix the heating issue please");

    expect(getAppState().conversationById["conv-1"]?.title).toBe(
      "Fix the heating issue…",
    );
    expect(messageStorage.get(existingMessage.id)).toBeTruthy();
  });

  it("does not touch a conversation that already has a real title", async () => {
    seed({ title: "Quarterly report", withExistingMessage: true });

    await sendChatMessage("conv-1", "Something else entirely");

    expect(getAppState().conversationById["conv-1"]?.title).toBe(
      "Quarterly report",
    );
  });

  it("moves the conversation to the top of the sidebar order", async () => {
    await sendChatMessage("conv-1", "Hello");

    expect(getAppState().chat.conversationIds).toEqual([
      "conv-1",
      "conv-other",
      "conv-old",
    ]);
  });

  it("serializes concurrent sends so the newest timestamp wins", async () => {
    await Promise.all([
      sendChatMessage("conv-1", "Please help me fix the heating"),
      sendChatMessage("conv-1", "It stopped working yesterday evening"),
    ]);

    const messages = [...messageStorage.values()].sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt),
    );
    expect(messages).toHaveLength(2);
    // The first send names the chat. The second send runs after it and keeps
    // the name, so the persisted row carries the newer timestamp.
    const persisted = conversationStorage.get("conv-1");
    expect(persisted?.title).toBe("Please help me fix…");
    expect(persisted?.updatedAt).toBe(messages[1]?.createdAt);
  });

  it("still delivers the message and runs the agent when the update fails", async () => {
    repoMocks.rejectNextUpdate = true;

    await sendChatMessage("conv-1", "Can you help me write an email?");
    // The next send retries the title and timestamp bump.
    await sendChatMessage("conv-1", "It is about the broken heater");

    // The failed title/timestamp bump is recorded through the structured
    // logger (the mock is cleared in beforeEach). Only the first send hit
    // the failure; the retry succeeded silently.
    expect(getLoggerMock.error).toHaveBeenCalledTimes(1);
    expect(messageStorage.size).toBe(2);
    expect(runAgentMock).toHaveBeenCalledTimes(2);
    // The failed bump never reached the store, and the retry retitled the
    // row from the second message.
    expect(getAppState().conversationById["conv-1"]?.title).toBe(
      "It is about the…",
    );
  });

  it("a send that lands after deleteConversation never persists a message", async () => {
    // The conversation is alive at send time. The delete completes first,
    // then the send is enqueued, then the send reaches the front of the
    // queue. persistSend re-reads the store and aborts because the
    // conversation is gone.
    seed();
    await sendChatMessage("conv-1", "Before delete");
    await deleteConversation("conv-1");
    expect(getAppState().conversationById["conv-1"]).toBeUndefined();

    // The delete cascades to the conversation's messages, so storage is
    // empty before the second send is even attempted.
    expect(messageStorage.size).toBe(0);

    await sendChatMessage("conv-1", "After delete");

    // The second send must not have created a message, re-added the
    // conversation to the sidebar, or triggered the agent.
    expect(messageStorage.size).toBe(0);
    expect(getAppState().chat.conversationIds.includes("conv-1")).toBe(false);
    expect(runAgentMock).toHaveBeenCalledTimes(1);
  });

  it("a delete that starts during a send skips the agent for that send", async () => {
    // Queue a send, then race a delete against it. The send's persist
    // either lands before the repo delete (and the conversation is
    // gone by the time we re-check) or after (and persistSend bails).
    // In both cases the agent must not run.
    seed();
    const sendPromise = sendChatMessage("conv-1", "Racing send");
    const deletePromise = deleteConversation("conv-1");
    await Promise.all([sendPromise, deletePromise]);

    expect(runAgentMock).not.toHaveBeenCalled();
    expect(getAppState().conversationById["conv-1"]).toBeUndefined();
    expect(getAppState().chat.conversationIds.includes("conv-1")).toBe(false);
  });

  it("a persist failure rejects the send and skips the agent", async () => {
    // Make createChatMessage reject. The send must re-throw so the
    // caller's error handling runs, and the agent must not run
    // because no message reached storage.
    repoMocks.rejectNextCreate = true;
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    try {
      await expect(sendChatMessage("conv-1", "This will fail")).rejects.toThrow(
        "persist rejected",
      );
      expect(runAgentMock).not.toHaveBeenCalled();
      expect(messageStorage.size).toBe(0);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("treats a persisted message as not-first when the in-memory list is stale", async () => {
    // Seed a persisted message but leave the in-memory list empty,
    // as if a send raced a pending loadChatMessages. The persisted
    // count means the new message is not the first, but the old
    // title is still the placeholder so the new message re-derives
    // the title from its content.
    seed({ withExistingMessage: true });
    const state = getAppState();
    state.chatMessageIdsByConversationId["conv-1"] = [];
    setAppState(state, true);

    await sendChatMessage(
      "conv-1",
      "Please help me write a very long email about something",
    );

    expect(getAppState().conversationById["conv-1"]?.title).toBe(
      "Please help me write…",
    );
    expect(messageStorage.size).toBe(2);
  });

  it("keeps the sidebar order when the conversation update fails", async () => {
    // A failed updateConversation must not move the conversation to
    // the top of the local order; otherwise a reload would show a
    // different order than the persisted one until a later send
    // retries.
    seed();
    repoMocks.rejectNextUpdate = true;
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    try {
      await sendChatMessage("conv-1", "Hello");
      expect(getAppState().chat.conversationIds).toEqual([
        "conv-other",
        "conv-1",
        "conv-old",
      ]);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("falls back to not-first when the persisted list query fails", async () => {
    // A transient repo failure on listChatMessages must not abort
    // the send. The send still persists and runs the agent, and the
    // isFirstMessage decision defaults to not-first so a stale
    // transient error does not risk overwriting a real title.
    // Seed a conversation with an existing real title.
    seed({ title: "Quarterly report", withExistingMessage: true });
    // Clear the in-memory list to simulate a stale empty read.
    const state = getAppState();
    state.chatMessageIdsByConversationId["conv-1"] = [];
    setAppState(state, true);

    repoMocks.rejectNextList = true;
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    try {
      await sendChatMessage("conv-1", "Hello");

      expect(messageStorage.size).toBe(2);
      expect(runAgentMock).toHaveBeenCalledTimes(1);
      // The title must not be overwritten because the failed
      // persisted read defaults to not-first.
      expect(getAppState().conversationById["conv-1"]?.title).toBe(
        "Quarterly report",
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("skips the persisted-count probe when the in-memory list is non-empty", async () => {
    // When the in-memory list already proves the message is not the
    // first, the probe must not run. A rejection on the probe would
    // otherwise abort an otherwise-fine send.
    seed({ withExistingMessage: true });

    // Import the repos module and spy on getChatMessageRepo to wrap
    // listChatMessages with a tracking spy.
    const reposModule = await import("../repos");
    const { getChatMessageRepo: originalGet } = reposModule;
    const listSpy = vi.fn();
    const spy = vi
      .spyOn(reposModule, "getChatMessageRepo")
      .mockImplementation(() => {
        const repo = originalGet();
        return {
          ...repo,
          listChatMessages: (id: string) => {
            listSpy(id);
            return repo.listChatMessages(id);
          },
        } as ReturnType<typeof originalGet>;
      });

    try {
      await sendChatMessage("conv-1", "Follow up");
      expect(listSpy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

describe("deleteConversation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repoMocks.rejectNextUpdate = false;
    repoMocks.rejectNextCreate = false;
    repoMocks.rejectNextDelete = false;
    conversationStorage.clear();
    messageStorage.clear();
    seed();
  });

  it("keeps the in-memory store intact when the repo delete rejects", async () => {
    // The conversation must remain visible so the user can retry the
    // delete. The deletingConversationIds flag must also be cleared
    // so a subsequent send can reach the store.
    repoMocks.rejectNextDelete = true;

    await expect(deleteConversation("conv-1")).rejects.toThrow(
      "delete rejected",
    );

    expect(getAppState().conversationById["conv-1"]).toBeDefined();
    expect(getAppState().chat.conversationIds.includes("conv-1")).toBe(true);

    // A send after the failed delete must still persist and run the
    // agent, proving the deleting flag was cleared.
    await sendChatMessage("conv-1", "After failed delete");
    expect(messageStorage.size).toBe(1);
    expect(runAgentMock).toHaveBeenCalledTimes(1);
  });

  it("aborts a running agent as soon as the delete starts", async () => {
    // The agent run lives outside the send queue, so deleteConversation must
    // stop the loop itself. Without this, a conversation deleted mid-run
    // keeps burning LLM iterations and persisting assistant messages against
    // a row that no longer exists.
    await deleteConversation("conv-1");

    expect(abortAgentLoopMock).toHaveBeenCalledTimes(1);
    expect(abortAgentLoopMock).toHaveBeenCalledWith("conv-1");
  });
});

describe("retryAssistant", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repoMocks.rejectNextUpdate = false;
    repoMocks.rejectNextCreate = false;
    repoMocks.rejectNextDelete = false;
    repoMocks.rejectNextList = false;
    repoMocks.rejectNextMessageDelete = false;
    conversationStorage.clear();
    messageStorage.clear();
    seed();
  });

  const seedThread = () => {
    const user = {
      id: "u1",
      conversationId: "conv-1",
      role: "user",
      content: "question",
      createdAt: "2026-08-20T10:01:00.000Z",
      metadata: null,
    } as ChatMessage;
    const assistant = {
      id: "a1",
      conversationId: "conv-1",
      role: "assistant",
      content: "stale answer",
      createdAt: "2026-08-20T10:02:00.000Z",
      metadata: null,
    } as ChatMessage;
    const state = getAppState();
    messageStorage.set(user.id, { ...user });
    messageStorage.set(assistant.id, { ...assistant });
    const next = structuredClone(state);
    next.chatMessageById[user.id] = { ...user };
    next.chatMessageById[assistant.id] = { ...assistant };
    next.chatMessageIdsByConversationId["conv-1"] = [user.id, assistant.id];
    setAppState(next, true);
  };

  it("drops the trailing attempt and reruns the agent", async () => {
    seedThread();
    await retryAssistant("conv-1");

    const state = getAppState();
    expect(state.chatMessageIdsByConversationId["conv-1"]).toEqual(["u1"]);
    expect(state.chatMessageById["a1"]).toBeUndefined();
    expect(runAgentMock).toHaveBeenCalledTimes(1);
    expect(runAgentMock).toHaveBeenCalledWith("conv-1", {
      agentType: "chat",
    });
  });

  it("reserves a retry before its first asynchronous write", async () => {
    seedThread();
    await Promise.all([retryAssistant("conv-1"), retryAssistant("conv-1")]);
    expect(runAgentMock).toHaveBeenCalledTimes(1);
    expect([...messageStorage.keys()]).toEqual(["u1"]);
  });

  it("does not edit a conversation whose retry is still preparing", async () => {
    seedThread();
    await Promise.all([
      retryAssistant("conv-1"),
      editAndResend("conv-1", "u1", "overlapping edit"),
    ]);
    expect(runAgentMock).toHaveBeenCalledTimes(1);
    expect(messageStorage.get("u1")?.content).toBe("question");
    expect([...messageStorage.keys()]).toEqual(["u1"]);
  });

  it("holds the reservation until generation finishes and then allows retry", async () => {
    seedThread();
    // Replaced by the Promise executor below; the initializer only types the
    // binding until that runs.
    let finish: () => void = () => undefined;
    runAgentMock.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const first = retryAssistant("conv-1");
    try {
      await vi.waitFor(() => expect(runAgentMock).toHaveBeenCalledTimes(1));
      await Promise.all([
        retryAssistant("conv-1"),
        editAndResend("conv-1", "u1", "overlapping edit"),
      ]);
      expect(runAgentMock).toHaveBeenCalledTimes(1);
      expect(messageStorage.get("u1")?.content).toBe("question");
    } finally {
      finish();
      await first;
    }
    await retryAssistant("conv-1");
    expect(runAgentMock).toHaveBeenCalledTimes(2);
  });

  it("releases the reservation when generation rejects", async () => {
    seedThread();
    runAgentMock.mockRejectedValueOnce(new Error("generation rejected"));
    await expect(retryAssistant("conv-1")).rejects.toThrow(
      "generation rejected",
    );
    await retryAssistant("conv-1");
    expect(runAgentMock).toHaveBeenCalledTimes(2);
  });

  it("releases the retry reservation after a rejected history write", async () => {
    seedThread();
    repoMocks.rejectNextMessageDelete = true;
    await expect(retryAssistant("conv-1")).rejects.toThrow(
      "message delete rejected",
    );
    expect([...messageStorage.keys()]).toEqual(["u1", "a1"]);
    expect(runAgentMock).not.toHaveBeenCalled();
    await retryAssistant("conv-1");
    expect(runAgentMock).toHaveBeenCalledTimes(1);
    expect([...messageStorage.keys()]).toEqual(["u1"]);
  });

  it("just reruns when the user message has no attempt yet", async () => {
    const state = getAppState();
    const user = {
      id: "u1",
      conversationId: "conv-1",
      role: "user",
      content: "question",
      createdAt: "2026-08-20T10:01:00.000Z",
      metadata: null,
    } as ChatMessage;
    messageStorage.set(user.id, { ...user });
    const next = structuredClone(state);
    next.chatMessageById[user.id] = { ...user };
    next.chatMessageIdsByConversationId["conv-1"] = [user.id];
    setAppState(next, true);

    await retryAssistant("conv-1");

    expect(getAppState().chatMessageIdsByConversationId["conv-1"]).toEqual([
      "u1",
    ]);
    expect(runAgentMock).toHaveBeenCalledTimes(1);
  });

  it("does nothing without a user message", async () => {
    await retryAssistant("conv-1");
    expect(runAgentMock).not.toHaveBeenCalled();
  });

  it.each(["idle", "calling-llm", "processing-tools"] as const)(
    "does nothing while the agent is %s",
    async (status) => {
      seedThread();
      const state = getAppState();
      const next = structuredClone(state);
      next.agentStateByConversationId["conv-1"] = {
        status,
        agentType: "chat",
        iteration: 1,
        maxIterations: 10,
        toolCalls: [],
        currentToolIndex: 0,
        aborted: false,
      };
      setAppState(next, true);

      await retryAssistant("conv-1");

      expect(runAgentMock).not.toHaveBeenCalled();
      expect(getAppState().chatMessageIdsByConversationId["conv-1"]).toEqual([
        "u1",
        "a1",
      ]);
    },
  );
});

describe("editAndResend", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repoMocks.rejectNextUpdate = false;
    repoMocks.rejectNextCreate = false;
    repoMocks.rejectNextDelete = false;
    repoMocks.rejectNextList = false;
    repoMocks.rejectNextMessageDelete = false;
    conversationStorage.clear();
    messageStorage.clear();
    seed();
  });

  const seedThread = (assistantMetadata: Record<string, unknown> | null) => {
    const messages = [
      {
        id: "u1",
        conversationId: "conv-1",
        role: "user",
        content: "first",
        createdAt: "2026-08-20T10:01:00.000Z",
        metadata: null,
      },
      {
        id: "a1",
        conversationId: "conv-1",
        role: "assistant",
        content: "answer",
        createdAt: "2026-08-20T10:02:00.000Z",
        metadata: assistantMetadata,
      },
      {
        id: "u2",
        conversationId: "conv-1",
        role: "user",
        content: "second",
        createdAt: "2026-08-20T10:03:00.000Z",
        metadata: null,
      },
    ] as ChatMessage[];
    const state = getAppState();
    const next = structuredClone(state);
    for (const m of messages) {
      messageStorage.set(m.id, { ...m });
      next.chatMessageById[m.id] = { ...m };
    }
    next.chatMessageIdsByConversationId["conv-1"] = messages.map((m) => m.id);
    setAppState(next, true);
  };

  it("replaces the edited message and everything after it", async () => {
    seedThread(null);
    await editAndResend("conv-1", "u1", "first, revised");

    const state = getAppState();
    const ids = state.chatMessageIdsByConversationId["conv-1"] ?? [];
    expect(ids).toHaveLength(1);
    expect(state.chatMessageById[ids[0]]?.content).toBe("first, revised");
    expect(state.chatMessageById[ids[0]]?.role).toBe("user");
    expect(runAgentMock).toHaveBeenCalledTimes(1);
  });

  it("preserves the original thread when the replacement cannot be saved", async () => {
    seedThread(null);
    repoMocks.rejectNextCreate = true;

    await expect(editAndResend("conv-1", "u1", "revised")).rejects.toThrow(
      "persist rejected",
    );

    expect([...messageStorage.keys()]).toEqual(["u1", "a1", "u2"]);
    expect(messageStorage.get("u1")?.content).toBe("first");
    expect(getAppState().chatMessageIdsByConversationId["conv-1"]).toEqual([
      "u1",
      "a1",
      "u2",
    ]);
    expect(runAgentMock).not.toHaveBeenCalled();
  });

  it("removes the staged replacement if deleting the original tail fails", async () => {
    seedThread(null);
    repoMocks.rejectNextMessageDelete = true;

    await expect(editAndResend("conv-1", "u1", "revised")).rejects.toThrow(
      "message delete rejected",
    );

    expect([...messageStorage.keys()]).toEqual(["u1", "a1", "u2"]);
    expect(getAppState().chatMessageIdsByConversationId["conv-1"]).toEqual([
      "u1",
      "a1",
      "u2",
    ]);
    expect(runAgentMock).not.toHaveBeenCalled();
    await editAndResend("conv-1", "u1", "retry");
    expect(
      [...messageStorage.values()].map((message) => message.content),
    ).toEqual(["retry"]);
  });

  it("does not destroy history for an empty edit", async () => {
    seedThread(null);
    await editAndResend("conv-1", "u1", "   ");
    expect([...messageStorage.keys()]).toEqual(["u1", "a1", "u2"]);
    expect(runAgentMock).not.toHaveBeenCalled();
  });

  it("flags later tool activity for confirmation", () => {
    seedThread({
      type: "reasoning",
      toolCalls: [{ id: "tc1", name: "paste", arguments: "{}" }],
    });
    expect(laterMessagesHaveToolActivity("conv-1", "u1")).toBe(true);
    expect(laterMessagesHaveToolActivity("conv-1", "a1")).toBe(false);
    expect(laterMessagesHaveToolActivity("conv-1", "u2")).toBe(false);
  });

  it("sees no tool activity without tool calls", () => {
    seedThread(null);
    expect(laterMessagesHaveToolActivity("conv-1", "u1")).toBe(false);
  });

  it("refuses a non-user target", async () => {
    seedThread(null);
    await editAndResend("conv-1", "a1", "hijack");

    expect(getAppState().chatMessageIdsByConversationId["conv-1"]).toEqual([
      "u1",
      "a1",
      "u2",
    ]);
    expect(runAgentMock).not.toHaveBeenCalled();
  });

  it("does nothing while the agent is running", async () => {
    seedThread(null);
    const state = getAppState();
    const next = structuredClone(state);
    next.agentStateByConversationId["conv-1"] = {
      status: "processing-tools",
      agentType: "chat",
      iteration: 1,
      maxIterations: 10,
      toolCalls: [],
      currentToolIndex: 0,
      aborted: false,
    };
    setAppState(next, true);

    await editAndResend("conv-1", "u1", "revised");

    expect(getAppState().chatMessageIdsByConversationId["conv-1"]).toEqual([
      "u1",
      "a1",
      "u2",
    ]);
    expect(runAgentMock).not.toHaveBeenCalled();
  });
});

const createDeferred = <T = void>() => {
  const box: {
    resolve?: (value: T | PromiseLike<T>) => void;
    reject?: (reason?: unknown) => void;
  } = {};
  const promise = new Promise<T>((resolve, reject) => {
    box.resolve = resolve;
    box.reject = reject;
  });
  return {
    promise,
    resolve: (value: T | PromiseLike<T>) => box.resolve?.(value),
    reject: (reason?: unknown) => box.reject?.(reason),
  };
};

describe("requestNewConversation and empty-thread reuse", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repoMocks.rejectNextUpdate = false;
    repoMocks.rejectNextCreate = false;
    repoMocks.rejectNextConversationCreate = false;
    repoMocks.rejectNextConversationList = false;
    repoMocks.rejectNextDelete = false;
    repoMocks.rejectNextList = false;
    repoMocks.rejectNextMessageDelete = false;
    repoMocks.deferNextConversationCreate = null;
    repoMocks.deferNextMessageList = null;
    conversationStorage.clear();
    messageStorage.clear();
    seed();
  });

  const makeConversation = (id: string): Conversation => ({
    id,
    title: "New conversation",
    createdAt: "2026-08-20T10:05:00.000Z",
    updatedAt: "2026-08-20T10:05:00.000Z",
  });

  it("initializes an empty message list on createConversation", async () => {
    const created = await createConversation(makeConversation("conv-created"));
    expect(created.id).toBe("conv-created");
    expect(
      getAppState().chatMessageIdsByConversationId["conv-created"],
    ).toEqual([]);
    expect(canReuseEmptyConversation("conv-created")).toBe(true);
  });

  it("reuses an already empty conversation without creating a duplicate", async () => {
    const result = await requestNewConversation(
      "conv-1",
      makeConversation("conv-dup"),
    );

    expect(result).toEqual({
      conversation: getAppState().conversationById["conv-1"],
      created: false,
    });
    expect(conversationCreateSpy).not.toHaveBeenCalled();
    expect(conversationStorage.size).toBe(0);
  });

  it("creates one new conversation from a populated thread", async () => {
    seed({ withExistingMessage: true });

    const result = await requestNewConversation(
      "conv-1",
      makeConversation("conv-next"),
    );

    expect(result).toEqual({
      conversation: getAppState().conversationById["conv-next"],
      created: true,
    });
    expect(conversationCreateSpy).toHaveBeenCalledTimes(1);
    expect(getAppState().chat.conversationIds[0]).toBe("conv-next");
  });

  it("deduplicates concurrent requestNewConversation calls while creation is pending", async () => {
    seed({ withExistingMessage: true });
    const deferred = createDeferred<Conversation>();
    repoMocks.deferNextConversationCreate = () => deferred.promise;

    const first = requestNewConversation("conv-1", makeConversation("conv-a"));
    const second = requestNewConversation("conv-1", makeConversation("conv-b"));

    await vi.waitFor(() =>
      expect(conversationCreateSpy).toHaveBeenCalledTimes(1),
    );
    deferred.resolve(makeConversation("conv-a"));

    const [r1, r2] = await Promise.all([first, second]);
    expect(conversationCreateSpy).toHaveBeenCalledTimes(1);
    expect(r1).toEqual(r2);
    expect(r1?.created).toBe(true);
    expect(r1?.conversation.id).toBe("conv-a");
    expect(
      getAppState().chat.conversationIds.filter((id) => id === "conv-a"),
    ).toHaveLength(1);
    expect(getAppState().conversationById["conv-b"]).toBeUndefined();
  });

  it("releases the single-flight creation guard after a repo rejection", async () => {
    seed({ withExistingMessage: true });
    repoMocks.rejectNextConversationCreate = true;

    await expect(
      requestNewConversation("conv-1", makeConversation("conv-fail")),
    ).rejects.toThrow("conversation create rejected");

    const retry = await requestNewConversation(
      "conv-1",
      makeConversation("conv-retry"),
    );
    expect(retry?.created).toBe(true);
    expect(retry?.conversation.id).toBe("conv-retry");
    expect(conversationCreateSpy).toHaveBeenCalledTimes(2);
  });

  it("waits for an in-flight loadChatMessages before deciding reuse vs creation", async () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.conversationById["conv-unloaded"] = {
      ...baseConversation,
      id: "conv-unloaded",
    };
    state.chat.conversationIds = ["conv-unloaded"];
    setAppState(state, true);

    const deferredList = createDeferred<ChatMessage[]>();
    repoMocks.deferNextMessageList = () => deferredList.promise;

    const loadPromise = loadChatMessages("conv-unloaded");
    const requestPromise = requestNewConversation(
      "conv-unloaded",
      makeConversation("conv-new"),
    );
    expect(conversationCreateSpy).not.toHaveBeenCalled();

    deferredList.resolve([]);
    await loadPromise;
    const result = await requestPromise;

    expect(result).toEqual({
      conversation: getAppState().conversationById["conv-unloaded"],
      created: false,
    });
    expect(conversationCreateSpy).not.toHaveBeenCalled();
  });

  it("does not treat a thread with a pending send as empty", async () => {
    const deferredSend = createDeferred<ChatMessage[]>();
    const listEntered = createDeferred<void>();
    repoMocks.deferNextMessageList = () => {
      listEntered.resolve();
      return deferredSend.promise;
    };
    const sendPromise = sendChatMessage("conv-1", "First message");
    expect(canReuseEmptyConversation("conv-1")).toBe(false);
    await listEntered.promise;
    deferredSend.resolve([]);
    await sendPromise;
    expect(canReuseEmptyConversation("conv-1")).toBe(false);
  });

  it("does not treat a thread with an active agent or pending delete as empty", async () => {
    const withAgent = structuredClone(getAppState());
    withAgent.agentStateByConversationId["conv-1"] = {
      status: "calling-llm",
      agentType: "chat",
      iteration: 1,
      maxIterations: 10,
      toolCalls: [],
      currentToolIndex: 0,
      aborted: false,
    };
    setAppState(withAgent, true);
    expect(canReuseEmptyConversation("conv-1")).toBe(false);

    seed();
    const deletePromise = deleteConversation("conv-1");
    expect(canReuseEmptyConversation("conv-1")).toBe(false);
    await deletePromise;
  });

  it("coalesces concurrent loadChatMessages reads and skips deleted threads", async () => {
    const state = structuredClone(getAppState());
    delete state.chatMessageIdsByConversationId["conv-1"];
    setAppState(state, true);

    const deferredList = createDeferred<ChatMessage[]>();
    repoMocks.deferNextMessageList = () => deferredList.promise;
    const first = loadChatMessages("conv-1");
    const second = loadChatMessages("conv-1");
    await vi.waitFor(() => expect(messageListSpy).toHaveBeenCalledTimes(1));
    deferredList.resolve([]);
    await Promise.all([first, second]);
    expect(messageListSpy).toHaveBeenCalledTimes(1);
    expect(canReuseEmptyConversation("conv-1")).toBe(true);

    // If a conversation starts deleting while loadChatMessages is in flight,
    // the finished load must not re-seed chatMessageIdsByConversationId.
    const state2 = structuredClone(getAppState());
    delete state2.chatMessageIdsByConversationId["conv-1"];
    setAppState(state2, true);
    const lateList = createDeferred<ChatMessage[]>();
    repoMocks.deferNextMessageList = () => lateList.promise;
    const lateLoad = loadChatMessages("conv-1");
    const deleting = deleteConversation("conv-1");
    lateList.resolve([]);
    await Promise.all([lateLoad, deleting]);
    expect(
      getAppState().chatMessageIdsByConversationId["conv-1"],
    ).toBeUndefined();
  });

  it("preserves hydrated messages when an overlapping delete fails", async () => {
    const existing: ChatMessage = {
      id: "msg-kept",
      conversationId: "conv-1",
      role: "user",
      content: "Keep me on delete failure",
      createdAt: "2026-08-20T10:01:00.000Z",
      metadata: null,
    };
    const state = structuredClone(getAppState());
    delete state.chatMessageIdsByConversationId["conv-1"];
    setAppState(state, true);

    const deferredLoad = createDeferred<ChatMessage[]>();
    const listEntered = createDeferred<void>();
    repoMocks.deferNextMessageList = () => {
      listEntered.resolve();
      return deferredLoad.promise;
    };
    repoMocks.rejectNextDelete = true;

    const loading = loadChatMessages("conv-1");
    const deleting = deleteConversation("conv-1");
    await listEntered.promise;
    deferredLoad.resolve([existing]);

    await expect(deleting).rejects.toThrow("delete rejected");
    await loading;
    expect(getAppState().chatMessageIdsByConversationId["conv-1"]).toEqual([
      "msg-kept",
    ]);
    expect(getAppState().chatMessageById["msg-kept"]?.content).toBe(
      "Keep me on delete failure",
    );
  });

  it("records error status without rejecting when loadConversations fails", async () => {
    repoMocks.rejectNextConversationList = true;
    await expect(loadConversations()).resolves.toBeUndefined();
    expect(getAppState().chat.status).toBe("error");
    expect(await resolveReusableEmptyConversation("conv-missing")).toBeNull();
  });
});
