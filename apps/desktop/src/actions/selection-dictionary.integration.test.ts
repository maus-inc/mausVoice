import type { Term } from "@maus-inc/types";
import type { IntlShape } from "react-intl";
import { beforeEach, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../state/app.state";
import { getAppState, setAppState } from "../store";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  create: vi.fn(),
  notice: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: mocks.invoke,
}));
vi.mock("../repos", () => ({
  getTermRepo: () => ({ createTerm: mocks.create }),
}));
vi.mock("./local-storage.actions", () => ({ setLocalStorageValue: vi.fn() }));
vi.mock("../utils/overlay.utils", () => ({
  sendPillFlashMessage: mocks.notice,
}));
vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({ warning: vi.fn(), error: vi.fn() }),
}));

import { addSelectedTextToDictionary } from "./selection-dictionary.actions";

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

const intl = {
  formatMessage: ({ defaultMessage }: { defaultMessage: string }) =>
    defaultMessage,
} as IntlShape;

beforeEach(() => {
  vi.resetAllMocks();
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  mocks.invoke.mockResolvedValue("Quokka");
});

it("warns when a committed selection loses its response, without claiming failure or retrying", async () => {
  const persisted: Term[] = [];
  mocks.create.mockImplementation(async (term: Term) => {
    persisted.push(term);
    throw new Error("response lost after commit");
  });
  await addSelectedTextToDictionary(intl);
  expect(persisted.map((term) => term.sourceValue)).toEqual(["Quokka"]);
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(getAppState().dictionary.termIds).toEqual([]);
  expect(mocks.notice).toHaveBeenCalledOnce();
  expect(mocks.notice).toHaveBeenCalledWith(
    "Check your dictionary; the selection may have been added.",
    { toastType: "error", duration: 8000 },
  );
});

it("does not start a second repository insert while the same selection is pending", async () => {
  const firstRead = deferred<string | null>();
  const secondRead = deferred<string | null>();
  let complete!: (term: Term) => void;
  let written!: Term;
  const pending = new Promise<Term>((resolve) => {
    complete = resolve;
  });
  mocks.create.mockImplementation((term: Term) => {
    written ??= term;
    return pending;
  });
  mocks.invoke
    .mockReturnValueOnce(firstRead.promise)
    .mockReturnValueOnce(secondRead.promise);
  const first = addSelectedTextToDictionary(intl);
  const second = addSelectedTextToDictionary(intl);
  await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(2));
  firstRead.resolve("Quokka");
  await vi.waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
  secondRead.resolve("quokka");
  await second;
  expect(mocks.create).toHaveBeenCalledTimes(1);
  complete(written);
  await first;
  expect(getAppState().dictionary.termIds).toHaveLength(1);
  expect(mocks.notice).toHaveBeenCalledOnce();
});
