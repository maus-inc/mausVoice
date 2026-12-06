import type { Nullable } from "./common.types";

export type RemoteDevicePlatform = "windows" | "macos";

export type RemoteDeviceRole = "sender" | "receiver" | "both";

export type PairedRemoteDevice = {
  id: string;
  name: string;
  platform: RemoteDevicePlatform;
  role: RemoteDeviceRole;
  sharedSecret: string;
  pairedAt: string;
  lastSeenAt: Nullable<string>;
  lastKnownAddress: Nullable<string>;
  trusted: boolean;
};

export type RemoteOutputMode = "local" | "remote";

export type RemoteOutputPreferences = {
  remoteOutputEnabled: boolean;
  remoteTargetDeviceId: Nullable<string>;
};

export type RemotePairingInvite = {
  version: 1;
  receiverDeviceId: string;
  receiverDeviceName: string;
  receiverPlatform: RemoteDevicePlatform;
  receiverAddress: string;
  pairingCode: string;
};

export type RemoteReceiverStatus = {
  enabled: boolean;
  deviceId: string;
  deviceName: string;
  devicePlatform: RemoteDevicePlatform;
  listenAddress: Nullable<string>;
  port: Nullable<number>;
  pairingCode: string;
  lastSenderDeviceId: Nullable<string>;
  lastEventId: Nullable<string>;
  lastDeliveryStatus: Nullable<string>;
  lastDeliveryAt: Nullable<string>;
  lastError: Nullable<string>;
  lastTargetClassName: Nullable<string>;
  lastTargetTitle: Nullable<string>;
  lastTargetEditable: Nullable<boolean>;
};

export type RouteTranscriptOutputArgs = {
  text: string;
  mode: "dictation";
  currentAppId: Nullable<string>;
  /**
   * Realtime interim segments must bypass the hands-free output delay:
   * the documented contract applies the wait "when you stop recording",
   * i.e. to final delivery only. Applying it per interim segment would
   * queue each behind the full delay and destroy realtime behavior.
   */
  isInterim?: boolean;
  /**
   * When true, the text is delivered without routing through the
   * review-before-insert composer. Used for streaming interim segments, which
   * must never spawn a blocking review popout on every token.
   */
  skipReview?: boolean;
  /**
   * Live cancellation answer for the take being delivered, when the caller has
   * one. Routing waits -- the review, the hands-free delay -- and the insert
   * itself happen after the caller's own checks, so a cancel that lands inside
   * them would otherwise still type the text. A cancelled request delivers
   * nothing.
   */
  isCancelled?: () => boolean;
  /**
   * True when the caller's utterance must not draw a progress label: the
   * router publishes "Inserting" itself, and a take that no longer owns the
   * pill would put that text on whichever recording does.
   */
  suppressProgressLabel?: boolean;
  /**
   * Called only for the review pill's Open action. It must return true only
   * after the edited text is durable, so the pill can safely settle and route
   * the user to History without losing an edit.
   */
  onReviewOpen?: (editedText: string) => Promise<boolean>;
};

export type RouteTranscriptOutputResult = {
  delivered: boolean;
  remote: boolean;
  /** Text actually delivered to the local or paired target, if any. */
  deliveredText: Nullable<string>;
};

export type PairingRequest = {
  type: "pairing_request";
  requestId: string;
  senderDeviceId: string;
  senderDeviceName: string;
  senderPlatform: RemoteDevicePlatform;
  pairingCode: string;
};

export type PairingAccept = {
  type: "pairing_accept";
  requestId: string;
  receiverDeviceId: string;
  receiverDeviceName: string;
  receiverPlatform: RemoteDevicePlatform;
  sharedSecret: string;
};

export type SessionHello = {
  type: "session_hello";
  sessionId: string;
  senderDeviceId: string;
  authToken: string;
};

export type SessionAck = {
  type: "session_ack";
  sessionId: string;
  receiverDeviceId: string;
};

export type Heartbeat = {
  type: "heartbeat";
  sessionId: string;
  sentAt: string;
};

export type FinalTextEvent = {
  type: "final_text";
  sessionId: string;
  eventId: string;
  sequence: number;
  text: string;
  mode: "dictation" | "test";
  createdAt: string;
};

export type DeliveryAck = {
  type: "delivery_ack";
  sessionId: string;
  eventId: string;
  sequence: number;
  deliveredAt: string;
};

export type DeliveryError = {
  type: "delivery_error";
  sessionId: string;
  eventId: string;
  sequence: number;
  code: string;
  message: string;
};

export type RemoteEnvelope =
  | PairingRequest
  | PairingAccept
  | SessionHello
  | SessionAck
  | Heartbeat
  | FinalTextEvent
  | DeliveryAck
  | DeliveryError;
