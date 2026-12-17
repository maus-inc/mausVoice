import { beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../i18n/intl", () => ({
  getIntl: () => ({ formatMessage: () => "" }),
}));

import { sendPillFlashMessage } from "./overlay.utils";
import { showToast } from "../actions/toast.actions";

beforeEach(() => invoke.mockReset().mockResolvedValue(undefined));

it("sends flash severity and duration through the serialized native toast queue", async () => {
  sendPillFlashMessage("Unconfirmed", { toastType: "error", duration: 8000 });
  // A later queued command resolves only once the fire-and-forget flash has run.
  await showToast({ message: "Next" });
  const payloads = invoke.mock.calls.map(([, args]) =>
    JSON.parse(args.payload),
  );
  expect(payloads).toHaveLength(2);
  expect(payloads[0]).toMatchObject({
    type: "toast",
    message: "Unconfirmed",
    toast_type: "error",
    duration: 8,
  });
  expect(payloads[1]).toMatchObject({
    type: "toast",
    message: "Next",
    toast_type: "info",
  });
});
