import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Term } from "@maus-inc/types";
import { INITIAL_APP_STATE } from "../state/app.state";
import { getAppState, setAppState } from "../store";

const termMocks = vi.hoisted(() => ({
  createTerm: vi.fn(),
  listTerms: vi.fn(),
  setLocalStorageValue: vi.fn(),
  warning: vi.fn(),
  nextId: 0,
}));

vi.mock("../repos", () => ({
  getTermRepo: () => ({
    createTerm: termMocks.createTerm,
    listTerms: termMocks.listTerms,
  }),
}));

vi.mock("./local-storage.actions", () => ({
  setLocalStorageValue: termMocks.setLocalStorageValue,
}));

vi.mock("../utils/log.utils", () => ({
  describeErrorForLog: (error: unknown) =>
    error instanceof Error ? error.name : typeof error,
  getLogger: () => ({
    info: vi.fn(),
    warning: termMocks.warning,
    error: vi.fn(),
    verbose: vi.fn(),
  }),
}));

// Deterministic ids: the dictionary's list order is built from them, so a
// random id would make the ordering assertions meaningless.
vi.mock("../utils/id.utils", () => ({
  createId: () => `id-${(termMocks.nextId += 1)}`,
}));

const incognito = vi.hoisted(() => ({ allowed: true }));

vi.mock("../utils/incognito.utils", () => ({
  isPersistenceAllowed: () => incognito.allowed,
}));

import { createGlossaryTerms, loadDictionary } from "./dictionary.actions";
import { trackDictionaryMutation } from "../utils/dictionary-mutations";
import {
  beginLocalDataClear,
  LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY,
} from "../utils/local-data-write-gate";

const persistAs = (term: Term): Promise<Term> => Promise.resolve(term);

const seed = () => {
  incognito.allowed = true;
  termMocks.nextId = 0;
  vi.clearAllMocks();
  termMocks.setLocalStorageValue.mockImplementation(() => undefined);
  setAppState(structuredClone(INITIAL_APP_STATE), true);
};

const sources = () =>
  getAppState().dictionary.termIds.map(
    (id) => getAppState().termById[id]?.sourceValue,
  );

describe("createGlossaryTerms", () => {
  beforeEach(seed);

  it("adds each value as its own glossary term", async () => {
    termMocks.createTerm.mockImplementation(persistAs);

    await expect(createGlossaryTerms(["Ralf", "Kubernetes"])).resolves.toEqual({
      created: [
        expect.objectContaining({ id: "id-1", sourceValue: "Ralf" }),
        expect.objectContaining({ id: "id-2", sourceValue: "Kubernetes" }),
      ],
      failed: 0,
    });

    expect(termMocks.createTerm).toHaveBeenCalledTimes(2);
    expect(sources()).toEqual(["Kubernetes", "Ralf"]);
    expect(
      termMocks.setLocalStorageValue.mock.calls.map(([key]) => key),
    ).toEqual([
      "mausvoice:checklist-dictionary",
      "mausvoice:checklist-dictionary",
    ]);
  });

  it("continues after a confirmed insert when checklist storage fails", async () => {
    termMocks.createTerm.mockImplementation(persistAs);
    termMocks.setLocalStorageValue.mockImplementationOnce(() => {
      throw new Error("checklist failure");
    });
    const result = await createGlossaryTerms(["first", "second"]);
    expect(result.failed).toBe(0);
    expect(result.created.map((term) => term.sourceValue)).toEqual([
      "first",
      "second",
    ]);
    expect(sources()).toEqual(["second", "first"]);
    expect(termMocks.warning).toHaveBeenCalledTimes(1);
  });

  it("writes nothing once private mode ends the persistence decision", async () => {
    incognito.allowed = false;
    termMocks.createTerm.mockImplementation(persistAs);

    await expect(
      createGlossaryTerms(["Ralf"], undefined, { requiresPersistence: true }),
    ).resolves.toEqual({ created: [], failed: 0 });

    expect(termMocks.createTerm).not.toHaveBeenCalled();
    expect(sources()).toEqual([]);
  });

  it("stops the remaining terms when private mode starts mid-write", async () => {
    termMocks.createTerm.mockImplementation((term: Term) => {
      incognito.allowed = false;
      return Promise.resolve(term);
    });

    const result = await createGlossaryTerms(["first", "second"], undefined, {
      requiresPersistence: true,
    });

    expect(result.created).toHaveLength(1);
    expect(termMocks.createTerm).toHaveBeenCalledTimes(1);
    expect(sources()).toEqual(["first"]);
  });

  it("keeps the manual path writing while private mode is on", async () => {
    incognito.allowed = false;
    termMocks.createTerm.mockImplementation(persistAs);

    await expect(createGlossaryTerms(["Ralf"])).resolves.toEqual({
      created: [expect.objectContaining({ id: "id-1", sourceValue: "Ralf" })],
      failed: 0,
    });

    expect(termMocks.createTerm).toHaveBeenCalledTimes(1);
  });

  it("skips a value that is only whitespace", async () => {
    termMocks.createTerm.mockImplementation(persistAs);

    await expect(createGlossaryTerms(["  ", "Ralf", ""])).resolves.toEqual({
      created: [expect.objectContaining({ id: "id-1", sourceValue: "Ralf" })],
      failed: 0,
    });

    expect(termMocks.createTerm).toHaveBeenCalledTimes(1);
    expect(sources()).toEqual(["Ralf"]);
  });

  it("rolls one term back and keeps the rest", async () => {
    termMocks.createTerm.mockImplementation((term: Term) =>
      term.sourceValue === "Kubernetes"
        ? Promise.reject(new Error("write refused"))
        : Promise.resolve(term),
    );

    const result = await createGlossaryTerms([
      "Ralf",
      "Kubernetes",
      "BigQuery",
    ]);

    expect(result.failed).toBe(1);
    expect(result.created.map((t) => t.sourceValue)).toEqual([
      "Ralf",
      "BigQuery",
    ]);
    // The failed term left nothing behind, and the surviving two keep the
    // reverse-of-input order the list is built by.
    expect(sources()).toEqual(["BigQuery", "Ralf"]);
    expect(termMocks.warning).toHaveBeenCalledTimes(1);
    expect(termMocks.setLocalStorageValue).toHaveBeenCalledTimes(2);
  });

  it("does not log a dictionary value included in an uncertain write error", async () => {
    termMocks.createTerm.mockRejectedValue(
      new Error("database rejected private Soniya"),
    );
    const result = await createGlossaryTerms(["Soniya"]);
    expect(result.failed).toBe(1);
    expect(termMocks.warning).toHaveBeenCalledWith(
      "Could not confirm glossary term creation.",
      "Error",
    );
    expect(JSON.stringify(termMocks.warning.mock.calls)).not.toContain(
      "Soniya",
    );
  });

  it("exposes the current limitation when a per-term response is lost after commit", async () => {
    const written: Term[] = [];
    termMocks.createTerm.mockImplementation((term: Term) => {
      written.push(term);
      if (term.sourceValue === "second") {
        return Promise.reject(new Error("response lost"));
      }
      return Promise.resolve(term);
    });
    const result = await createGlossaryTerms(["first", "second", "third"]);
    expect(written.map((term) => term.sourceValue)).toEqual([
      "first",
      "second",
      "third",
    ]);
    expect(result.created.map((term) => term.sourceValue)).toEqual([
      "first",
      "third",
    ]);
    expect(result.failed).toBe(1);
    expect(sources()).toEqual(["third", "first"]);
    const failedTerm = written.find((term) => term.sourceValue === "second");
    if (!failedTerm) throw new Error("expected the failed term to be written");
    expect(getAppState().termById[failedTerm.id]).toBeUndefined();
  });

  it("adds one value at a time, in the order given", async () => {
    const inFlight: string[] = [];
    const peak: string[] = [];
    termMocks.createTerm.mockImplementation(async (term: Term) => {
      inFlight.push(term.sourceValue);
      peak.push([...inFlight].join(","));
      await Promise.resolve();
      inFlight.pop();
      return term;
    });

    await createGlossaryTerms(["a", "b", "c"]);

    expect(peak).toEqual(["a", "b", "c"]);
  });
});

describe("dictionary list reads during writes", () => {
  beforeEach(seed);
  it("keeps an optimistic new term while its creation is pending", async () => {
    let release!: (value: Term) => void;
    let created!: Term;
    let persisted: Term | null = null;
    termMocks.createTerm.mockImplementation((term: Term) => {
      created = term;
      return new Promise<Term>((resolve) => {
        release = resolve;
      });
    });
    termMocks.listTerms.mockImplementation(() =>
      Promise.resolve(persisted ? [persisted] : []),
    );
    const creation = createGlossaryTerms(["new word"]);
    await vi.waitFor(() => expect(termMocks.createTerm).toHaveBeenCalled());
    const loading = loadDictionary();
    await Promise.resolve();
    await Promise.resolve();
    expect(sources()).toEqual(["new word"]);
    expect(termMocks.listTerms).not.toHaveBeenCalled();
    persisted = created;
    release(created);
    await creation;
    await loading;
    expect(sources()).toEqual(["new word"]);
  });

  it("waits for a write scheduled between an empty wait and the read", async () => {
    let release!: () => void;
    let write!: Promise<void>;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    queueMicrotask(() => {
      write = trackDictionaryMutation(() => pending);
    });
    termMocks.listTerms.mockResolvedValue([]);
    const loading = loadDictionary();
    await Promise.resolve();
    await Promise.resolve();
    expect(termMocks.listTerms).not.toHaveBeenCalled();
    release();
    await write;
    await loading;
    expect(termMocks.listTerms).toHaveBeenCalledTimes(1);
  });

  it("retries an older in-flight list after a new term is saved", async () => {
    let resolveOld!: (terms: Term[]) => void;
    let saved!: Term;
    termMocks.listTerms
      .mockImplementationOnce(
        () =>
          new Promise<Term[]>((resolve) => {
            resolveOld = resolve;
          }),
      )
      .mockImplementation(() => Promise.resolve([saved]));
    termMocks.createTerm.mockImplementation((term: Term) => {
      saved = term;
      return Promise.resolve(term);
    });
    const loading = loadDictionary();
    await vi.waitFor(() =>
      expect(termMocks.listTerms).toHaveBeenCalledTimes(1),
    );
    await createGlossaryTerms(["new word"]);
    resolveOld([]);
    await loading;
    expect(termMocks.listTerms).toHaveBeenCalledTimes(2);
    expect(sources()).toEqual(["new word"]);
  });

  it("drops stale dictionary terms when local data is cleared while listTerms is in flight", async () => {
    let resolveList!: (terms: Term[]) => void;
    termMocks.listTerms.mockImplementationOnce(
      () =>
        new Promise<Term[]>((resolve) => {
          resolveList = resolve;
        }),
    );

    const loading = loadDictionary();
    await vi.waitFor(() =>
      expect(termMocks.listTerms).toHaveBeenCalledTimes(1),
    );
    const releaseClear = await beginLocalDataClear();
    localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
    releaseClear();

    resolveList([
      {
        id: "stale-term",
        createdAt: "2026-01-01T00:00:00.000Z",
        sourceValue: "StaleWord",
        destinationValue: "",
        isReplacement: false,
      },
    ]);
    await loading;

    expect(getAppState().dictionary.termIds).toEqual([]);
    expect(getAppState().termById["stale-term"]).toBeUndefined();
  });

  it("tracks loading -> success on initial read, preserves success on refresh, and records error on failure", async () => {
    let resolveFirst!: (terms: Term[]) => void;
    termMocks.listTerms.mockImplementationOnce(
      () =>
        new Promise<Term[]>((resolve) => {
          resolveFirst = resolve;
        }),
    );

    const first = loadDictionary();
    expect(getAppState().dictionary.status).toBe("loading");
    await vi.waitFor(() =>
      expect(termMocks.listTerms).toHaveBeenCalledTimes(1),
    );
    resolveFirst([]);
    await first;
    expect(getAppState().dictionary.status).toBe("success");

    let resolveSecond!: (terms: Term[]) => void;
    termMocks.listTerms.mockImplementationOnce(
      () =>
        new Promise<Term[]>((resolve) => {
          resolveSecond = resolve;
        }),
    );
    const second = loadDictionary();
    expect(getAppState().dictionary.status).toBe("success");
    await vi.waitFor(() =>
      expect(termMocks.listTerms).toHaveBeenCalledTimes(2),
    );
    resolveSecond([]);
    await second;
    expect(getAppState().dictionary.status).toBe("success");

    setAppState(structuredClone(INITIAL_APP_STATE), true);
    termMocks.listTerms.mockRejectedValueOnce(new Error("read failed"));
    await expect(loadDictionary()).rejects.toThrow("read failed");
    expect(getAppState().dictionary.status).toBe("error");
  });
});
