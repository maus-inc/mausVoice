import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../state/app.state";
import { getAppState, produceAppState, setAppState } from "../store";
import { submitSignUp } from "./login.actions";

const { signUp, verifyEmail, init, member } = vi.hoisted(() => ({
  signUp: vi.fn(() => Promise.resolve()),
  verifyEmail: vi.fn(() => Promise.resolve()),
  init: vi.fn(() => Promise.resolve()),
  member: vi.fn(() => Promise.resolve(null)),
}));
vi.mock("../repos", () => ({
  getAuthRepo: () => ({
    signUpWithEmail: signUp,
    sendEmailVerificationForCurrentUser: verifyEmail,
  }),
  getMemberRepo: () => ({ tryInitialize: init, getMyMember: member }),
}));
vi.mock("../i18n/intl", () => ({
  getIntl: () => ({
    formatMessage: (message: { defaultMessage: string }) =>
      message.defaultMessage,
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  setAppState(structuredClone(INITIAL_APP_STATE), true);
});
afterEach(() => setAppState(structuredClone(INITIAL_APP_STATE), true));

describe("submitSignUp validation", () => {
  it.each([
    ["short password", "bad", "bad"],
    ["mismatched confirmation", "long-password", "different-password"],
    ["omitted confirmation", "long-password", ""],
  ])(
    "does not call the auth repo for a valid email with %s",
    async (_, password, confirmation) => {
      produceAppState((state) => {
        state.login.email = "synthetic@example.invalid";
        state.login.password = password;
        state.login.confirmPassword = confirmation;
      });
      await submitSignUp();
      expect(getAppState().login.hasSubmittedRegistration).toBe(true);
      expect(getAppState().login.status).toBe("idle");
      expect(signUp).not.toHaveBeenCalled();
      expect(init).not.toHaveBeenCalled();
    },
  );

  it("calls the auth repo when all supplied fields are valid", async () => {
    produceAppState((state) => {
      state.login.email = "synthetic@example.invalid";
      state.login.password = "long-password";
      state.login.confirmPassword = "long-password";
    });
    await submitSignUp();
    expect(signUp).toHaveBeenCalledOnce();
    expect(signUp).toHaveBeenCalledWith(
      "synthetic@example.invalid",
      "long-password",
    );
    expect(verifyEmail).toHaveBeenCalledOnce();
    expect(getAppState().login.status).toBe("success");
  });
});
