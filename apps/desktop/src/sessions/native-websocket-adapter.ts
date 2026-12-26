import {
  MAX_SOCKET_BUFFERED_BYTES,
  MAX_SOCKET_MESSAGE_BYTES,
} from "./streaming-session.utils";
import NativeWebSocket from "@tauri-apps/plugin-websocket";
import type { Message as NativeMessage } from "@tauri-apps/plugin-websocket";

const toMessageData = (message: NativeMessage): string | ArrayBuffer | null => {
  if (message.type === "Text") return message.data;
  if (message.type === "Binary") return Uint8Array.from(message.data).buffer;
  return null;
};

const bytesFor = (
  data: string | ArrayBufferLike | Blob | ArrayBufferView,
): number => {
  if (typeof data === "string")
    return new TextEncoder().encode(data).byteLength;
  if (data instanceof Blob) return data.size;
  if (ArrayBuffer.isView(data)) return data.byteLength;
  return data.byteLength;
};

const binaryArray = async (
  data: ArrayBufferLike | Blob | ArrayBufferView,
): Promise<number[]> => {
  if (data instanceof Blob)
    return Array.from(new Uint8Array(await data.arrayBuffer()));
  if (ArrayBuffer.isView(data)) {
    return Array.from(
      new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    );
  }
  return Array.from(new Uint8Array(data));
};

/**
 * Adapts Tauri's native WebSocket client to the small browser-WebSocket surface
 * used by the existing OpenAI Realtime protocol state machine. Native transport
 * is needed for saved custom endpoints because browser WebSocket cannot set
 * Authorization or other handshake headers.
 */
export class NativeWebSocketAdapter {
  readonly url: string;
  // These implement the standard WebSocket surface consumed by Realtime clients.
  readonly protocol = "";
  readonly extensions = "";
  binaryType: BinaryType = "arraybuffer";
  readyState: number = WebSocket.CONNECTING;
  bufferedAmount = 0;
  onopen: ((this: WebSocket, event: Event) => unknown) | null = null;
  onmessage: ((this: WebSocket, event: MessageEvent) => unknown) | null = null;
  onerror: ((this: WebSocket, event: Event) => unknown) | null = null;
  onclose: ((this: WebSocket, event: CloseEvent) => unknown) | null = null;

  private readonly headers: Record<string, string>;
  private nativeSocket: Awaited<
    ReturnType<typeof NativeWebSocket.connect>
  > | null = null;
  private removeListener: (() => void) | null = null;
  private sendQueue: Promise<void> = Promise.resolve();
  private closing = false;
  private canceled = false;
  private connectionTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    url: string,
    headers: Record<string, string>,
    timeoutMs = 10_000,
  ) {
    this.url = url;
    this.headers = headers;
    this.connectionTimer = setTimeout(() => {
      if (this.readyState !== WebSocket.CONNECTING) return;
      this.closing = true;
      this.readyState = WebSocket.CLOSING;
      this.onerror?.call(this as unknown as WebSocket, new Event("error"));
      this.finishClose(1006, "WebSocket connection timed out");
    }, timeoutMs);
  }

  connect(): void {
    void this.connectNative();
  }

  private async connectNative(): Promise<void> {
    try {
      const nativeSocket = await NativeWebSocket.connect(this.url, {
        headers: this.headers,
        writeBufferSize: 0,
        maxWriteBufferSize: MAX_SOCKET_BUFFERED_BYTES,
        maxMessageSize: MAX_SOCKET_MESSAGE_BYTES,
        maxFrameSize: MAX_SOCKET_MESSAGE_BYTES,
      });
      if (this.canceled) {
        await nativeSocket.disconnect().catch(() => undefined);
        return;
      }
      this.nativeSocket = nativeSocket;
      this.clearConnectionTimer();
      this.subscribeToNativeSocket(nativeSocket);
    } catch {
      this.handleConnectionFailure();
    }
  }

  private subscribeToNativeSocket(
    nativeSocket: Awaited<ReturnType<typeof NativeWebSocket.connect>>,
  ): void {
    const pendingMessages: NativeMessage[] = [];
    const removeListener = nativeSocket.addListener((message) => {
      this.receiveNativeMessage(message, pendingMessages);
    });
    // The plugin replays buffered frames inside addListener before returning
    // its disposer. A queued Close/read error can therefore close this adapter
    // before `removeListener` is assigned; clean up the returned disposer and
    // do not transition the already-closed socket back to OPEN.
    if (this.readyState === WebSocket.CLOSED) {
      removeListener();
      if (this.closing) void nativeSocket.disconnect().catch(() => undefined);
      return;
    }
    this.removeListener = removeListener;
    if (this.closing) {
      void nativeSocket.disconnect().catch(() => undefined);
      this.finishClose(1000, "Disconnected by client");
      return;
    }
    this.openNativeSocket(pendingMessages);
  }

  private receiveNativeMessage(
    message: NativeMessage,
    pendingMessages: NativeMessage[],
  ): void {
    // `addListener` synchronously replays frames buffered before JS could
    // subscribe. Match browser WebSocket ordering: OPEN/onopen must happen
    // before those messages are delivered, otherwise protocol handlers can
    // try to send while this adapter still reports CONNECTING.
    const queueBeforeOpen =
      this.readyState === WebSocket.CONNECTING &&
      typeof message !== "string" &&
      message.type !== "Close";
    if (queueBeforeOpen) {
      pendingMessages.push(message as NativeMessage);
      return;
    }
    this.dispatchNativeMessage(message);
  }

  private dispatchNativeMessage(message: NativeMessage): void {
    // tauri-plugin-websocket serializes a failed native read as a bare
    // string, although its TypeScript declaration only lists frames.
    // Surface that transport failure as the browser-compatible error/close
    // pair instead of silently dropping it as an unknown message.
    if (typeof message === "string") {
      this.onerror?.call(this as unknown as WebSocket, new Event("error"));
      this.finishClose(1006, "WebSocket read failed");
      return;
    }
    if (message.type === "Close") {
      this.finishClose(message.data?.code ?? 1000, message.data?.reason ?? "");
      return;
    }
    if (message.type === "Ping" || message.type === "Pong") return;
    const data = toMessageData(message);
    if (data !== null) this.emitMessage(data);
  }

  private openNativeSocket(pendingMessages: NativeMessage[]): void {
    this.readyState = WebSocket.OPEN;
    this.onopen?.call(this as unknown as WebSocket, new Event("open"));
    if (this.readyState !== WebSocket.OPEN) return;
    for (const message of pendingMessages) {
      if (this.readyState !== WebSocket.OPEN) break;
      const data = toMessageData(message);
      if (data !== null) this.emitMessage(data);
    }
  }

  private emitMessage(data: string | ArrayBuffer): void {
    this.onmessage?.call(
      this as unknown as WebSocket,
      new MessageEvent("message", { data }),
    );
  }

  private clearConnectionTimer(): void {
    if (this.connectionTimer) clearTimeout(this.connectionTimer);
    this.connectionTimer = null;
  }

  private handleConnectionFailure(): void {
    this.clearConnectionTimer();
    const failedSocket = this.nativeSocket;
    this.nativeSocket = null;
    this.removeListener?.();
    this.removeListener = null;
    if (this.readyState !== WebSocket.CLOSED) {
      this.closing = true;
      this.readyState = WebSocket.CLOSING;
    }
    void failedSocket?.disconnect().catch(() => undefined);
    if (this.readyState === WebSocket.CLOSED) return;
    this.onerror?.call(this as unknown as WebSocket, new Event("error"));
    this.finishClose(1006, "WebSocket connection failed");
  }

  send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
    if (this.readyState !== WebSocket.OPEN || !this.nativeSocket) {
      throw new DOMException("WebSocket is not open", "InvalidStateError");
    }
    const bytes = bytesFor(data);
    if (this.bufferedAmount + bytes > MAX_SOCKET_BUFFERED_BYTES) {
      throw new DOMException(
        "WebSocket send buffer is full",
        "QuotaExceededError",
      );
    }
    this.bufferedAmount += bytes;
    const socket = this.nativeSocket;
    this.sendQueue = this.sendQueue
      .then(async () => {
        if (this.canceled || socket !== this.nativeSocket) return;
        if (typeof data === "string") {
          await socket.send(data);
          return;
        }
        const payload = await binaryArray(data);
        if (this.canceled || socket !== this.nativeSocket) return;
        await socket.send(payload);
      })
      .catch(() => {
        if (this.canceled) return;
        this.onerror?.call(this as unknown as WebSocket, new Event("error"));
        this.close();
      })
      .finally(() => {
        this.bufferedAmount = Math.max(0, this.bufferedAmount - bytes);
      });
  }

  /** Wait for queued native sends to finish before replaying more audio. */
  async waitForDrain(timeoutMs = 5_000): Promise<boolean> {
    if (this.readyState !== WebSocket.OPEN) return false;

    let timeout: ReturnType<typeof setTimeout> | undefined;
    let drained = false;
    try {
      drained = await Promise.race([
        this.sendQueue.then(
          () => true,
          () => false,
        ),
        new Promise<boolean>((resolve) => {
          timeout = setTimeout(() => resolve(false), Math.max(0, timeoutMs));
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }

    return (
      drained &&
      !this.canceled &&
      this.readyState === WebSocket.OPEN &&
      this.bufferedAmount === 0
    );
  }

  /** Stop pending queued writes immediately when a recording is discarded. */
  cancel(code = 1000, reason = "Recording canceled"): void {
    if (this.readyState === WebSocket.CLOSED || this.canceled) return;
    this.canceled = true;
    this.closing = true;
    this.readyState = WebSocket.CLOSING;
    this.clearConnectionTimer();
    const socket = this.nativeSocket;
    if (socket) void socket.disconnect().catch(() => undefined);
    this.finishClose(code, reason);
  }

  close(code = 1000, reason = "Disconnected by client"): void {
    if (this.readyState === WebSocket.CLOSED || this.closing) return;
    this.closing = true;
    this.readyState = WebSocket.CLOSING;
    if (this.connectionTimer) clearTimeout(this.connectionTimer);
    this.connectionTimer = null;
    const socket = this.nativeSocket;
    if (socket) {
      void (async () => {
        // The plugin's `send` command awaits the native writer, and this
        // adapter serializes calls through sendQueue. Drain that queue before
        // the close frame so a stop cannot discard the final captured audio.
        await this.sendQueue;
        if (this.readyState === WebSocket.CLOSED) return;
        try {
          // The plugin's `disconnect()` sends its own default Close frame. We
          // already sent the caller's code and reason, so only use it as a
          // fallback if the requested close frame could not be written.
          await socket.send({
            type: "Close",
            data: { code, reason: reason.slice(0, 123) },
          });
        } catch {
          await socket.disconnect().catch(() => undefined);
        }
        this.finishClose(code, reason);
      })();
    } else {
      this.finishClose(code, reason);
    }
  }

  private finishClose(code: number, reason: string): void {
    const alreadyClosed = this.readyState === WebSocket.CLOSED;
    this.readyState = WebSocket.CLOSED;
    if (this.connectionTimer) clearTimeout(this.connectionTimer);
    this.connectionTimer = null;
    this.removeListener?.();
    this.removeListener = null;
    const nativeSocket = this.nativeSocket;
    this.nativeSocket = null;
    if (!this.closing) {
      void nativeSocket?.disconnect().catch(() => undefined);
    }
    if (alreadyClosed) return;
    this.onclose?.call(
      this as unknown as WebSocket,
      new CloseEvent("close", {
        code,
        reason: reason.slice(0, 123),
        wasClean: code === 1000,
      }),
    );
  }
}
