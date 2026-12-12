import { commands } from "@maus-inc/desktop-native-apis";

/** Refresh the native transport's host allowlist from saved API-key configs. */
export const refreshNativeWebSocketHostPolicy = async (): Promise<void> => {
  const result = await commands.refreshNativeWebsocketHosts();
  if (result.status === "error") throw new Error(result.error);
};
