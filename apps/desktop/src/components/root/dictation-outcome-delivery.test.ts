import { describe, expect, it, vi } from "vitest";
import type { PillOutcome } from "../../utils/overlay.utils";
import {
  outcomeSurfaceFor,
  routeTerminalOutcome,
} from "./dictation-outcome-delivery";

const outcome: PillOutcome = { text: "Saved for retry", tone: "success" };

const route = (overrides: {
  ownsPill?: () => boolean;
  visibilitySentToNative?: () => "hidden" | "while_active" | "persistent";
  sendToPill?: (
    outcome: PillOutcome,
    shouldShow: () => boolean,
  ) => Promise<boolean>;
}) => {
  const showSnackbar = vi.fn();
  const onPillError = vi.fn();
  const surfaceWindow = vi.fn();
  const retractFromPill = vi.fn();
  routeTerminalOutcome({
    outcome,
    ownsPill: overrides.ownsPill ?? (() => true),
    visibilitySentToNative:
      overrides.visibilitySentToNative ?? (() => "persistent"),
    sendToPill: overrides.sendToPill ?? (() => Promise.resolve(true)),
    retractFromPill,
    surfaceWindow,
    showSnackbar,
    onPillError,
  });
  return { showSnackbar, onPillError, surfaceWindow, retractFromPill };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("outcomeSurfaceFor", () => {
  it.each(["persistent", "while_active"] as const)(
    "keeps the outcome on the pill while it is set to %s",
    (visibility) => {
      expect(outcomeSurfaceFor(visibility)).toBe("pill");
    },
  );

  it("moves the outcome to the app window when the pill is hidden", () => {
    expect(outcomeSurfaceFor("hidden")).toBe("snackbar");
  });
});

describe("routeTerminalOutcome", () => {
  it("drops an outcome whose recording no longer owns the pill", async () => {
    const sendToPill = vi.fn(() => Promise.resolve(true));
    const { showSnackbar } = route({ ownsPill: () => false, sendToPill });
    await settle();

    expect(sendToPill).not.toHaveBeenCalled();
    expect(showSnackbar).not.toHaveBeenCalled();
  });

  it("sends the outcome to a visible pill and leaves the window alone", async () => {
    const sendToPill = vi.fn(() => Promise.resolve(true));
    const { showSnackbar } = route({ sendToPill });
    await settle();

    expect(sendToPill).toHaveBeenCalledWith(outcome, expect.any(Function));
    expect(showSnackbar).not.toHaveBeenCalled();
  });

  it("retracts a message that landed after a newer recording took the pill", async () => {
    let owns = true;
    const sendToPill = vi.fn(async () => {
      owns = false;
      return true;
    });
    const { retractFromPill, showSnackbar } = route({
      ownsPill: () => owns,
      sendToPill,
    });
    await settle();

    expect(retractFromPill).toHaveBeenCalledTimes(1);
    expect(showSnackbar).not.toHaveBeenCalled();
  });

  it("keeps a message that landed while its recording still owns the pill", async () => {
    const { retractFromPill } = route({});
    await settle();

    expect(retractFromPill).not.toHaveBeenCalled();
  });

  it("leaves the window alone when the pill takes the outcome", async () => {
    const { surfaceWindow } = route({});
    await settle();

    expect(surfaceWindow).not.toHaveBeenCalled();
  });

  it("shows the outcome in the app window when the pill is hidden", async () => {
    const sendToPill = vi.fn(() => Promise.resolve(true));
    const { showSnackbar, surfaceWindow } = route({
      visibilitySentToNative: () => "hidden",
      sendToPill,
    });
    await settle();

    expect(sendToPill).not.toHaveBeenCalled();
    expect(surfaceWindow).toHaveBeenCalledTimes(1);
    expect(showSnackbar).toHaveBeenCalledWith(outcome);
  });

  it("surfaces the window before the snackbar, so a hidden window still shows it", async () => {
    const order: string[] = [];
    routeTerminalOutcome({
      outcome,
      ownsPill: () => true,
      visibilitySentToNative: () => "hidden",
      sendToPill: () => Promise.resolve(true),
      retractFromPill: () => order.push("retract"),
      surfaceWindow: () => order.push("surface"),
      showSnackbar: () => order.push("snackbar"),
      onPillError: () => undefined,
    });
    await settle();

    expect(order).toEqual(["surface", "snackbar"]);
  });

  it("shows the outcome in the app window when the pill cannot be reached", async () => {
    const failure = new Error("no pill window");
    const { showSnackbar, onPillError, surfaceWindow } = route({
      sendToPill: () => Promise.reject(failure),
    });
    await settle();

    expect(onPillError).toHaveBeenCalledWith(failure);
    expect(surfaceWindow).toHaveBeenCalledTimes(1);
    expect(showSnackbar).toHaveBeenCalledWith(outcome);
  });

  it("moves the outcome to the window when the pill is hidden before delivery", async () => {
    let visibility: "hidden" | "persistent" = "persistent";
    const sendToPill = vi.fn(
      async (_outcome: PillOutcome, shouldShow: () => boolean) => {
        visibility = "hidden";
        return shouldShow();
      },
    );
    const { showSnackbar, surfaceWindow } = route({
      visibilitySentToNative: () => visibility,
      sendToPill,
    });
    await settle();

    expect(sendToPill).toHaveBeenCalledTimes(1);
    expect(surfaceWindow).toHaveBeenCalledTimes(1);
    expect(showSnackbar).toHaveBeenCalledWith(outcome);
  });

  it("leaves the window alone when the pill took the outcome at delivery", async () => {
    const sendToPill = vi.fn(
      async (_outcome: PillOutcome, shouldShow: () => boolean) => shouldShow(),
    );
    const { showSnackbar, surfaceWindow } = route({ sendToPill });
    await settle();

    expect(surfaceWindow).not.toHaveBeenCalled();
    expect(showSnackbar).not.toHaveBeenCalled();
  });

  it("keeps the outcome off the window when a newer recording took the pill", async () => {
    let owned = true;
    const { showSnackbar, onPillError } = route({
      ownsPill: () => owned,
      sendToPill: () => {
        owned = false;
        return Promise.reject(new Error("no pill window"));
      },
    });
    await settle();

    expect(onPillError).toHaveBeenCalled();
    expect(showSnackbar).not.toHaveBeenCalled();
  });

  it("does not surface the window for an outcome a newer recording owns", async () => {
    let owned = true;
    const { surfaceWindow } = route({
      ownsPill: () => owned,
      sendToPill: () => {
        owned = false;
        return Promise.reject(new Error("no pill window"));
      },
    });
    await settle();

    expect(surfaceWindow).not.toHaveBeenCalled();
  });
});
