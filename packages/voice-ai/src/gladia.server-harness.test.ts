import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import type { GladiaClient } from "@gladiaio/sdk";

/**
 * Drives the real `@gladiaio/sdk` client against a local HTTP and WebSocket
 * server instead of a faked socket. The SDK reads GLADIA_API_URL once when its
 * module loads, so the whole file shares one server and one client: the env is
 * set before the client is imported, and each test swaps the route handlers.
 * The server answers the routes the SDK calls: /v2/upload, /v2/pre-recorded and
 * /v2/pre-recorded/{id} for batch, /v2/live for streaming.
 */

type Route = (req: IncomingMessage, res: ServerResponse) => void;

let routes: Record<string, Route> = {};
let onWsConnection: (socket: WebSocket) => void = () => {};
let wsConnections = 0;
let wsUrl = "";
let client: GladiaClient;

const json = (res: ServerResponse, status: number, value: unknown): void => {
  res
    .writeHead(status, { "content-type": "application/json" })
    .end(JSON.stringify(value));
};

const waitFor = async (
  predicate: () => boolean,
  timeoutMs = 8000,
): Promise<void> => {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error("timed out waiting for the local server");
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};

let httpServer: ReturnType<typeof createServer>;
let wss: WebSocketServer;

beforeAll(async () => {
  httpServer = createServer((req, res) => {
    req.on("data", () => {});
    req.on("end", () => {
      const path = (req.url ?? "").split("?")[0];
      const handler = routes[`${req.method} ${path}`] ?? routes[path];
      if (handler) handler(req, res);
      else res.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve) =>
    httpServer.listen(0, "127.0.0.1", resolve),
  );
  const httpPort = (httpServer.address() as AddressInfo).port;

  wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((resolve) => wss.once("listening", () => resolve()));
  const wsPort = (wss.address() as AddressInfo).port;
  wsUrl = `ws://127.0.0.1:${wsPort}`;
  wss.on("connection", (socket) => {
    wsConnections += 1;
    onWsConnection(socket);
  });

  process.env.GLADIA_API_URL = `http://127.0.0.1:${httpPort}`;
  vi.resetModules();
  const { createGladiaLiveClient } = await import("./gladia.utils");
  client = createGladiaLiveClient({ apiKey: "test-key" });
});

afterAll(async () => {
  delete process.env.GLADIA_API_URL;
  for (const socket of wss.clients) socket.terminate();
  await new Promise<void>((resolve) => wss.close(() => resolve()));
  httpServer.closeAllConnections();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

describe("Gladia against a real local server", () => {
  it("uploads, creates a job and polls until done", async () => {
    let polls = 0;
    routes = {
      "POST /v2/upload": (_req, res) =>
        json(res, 200, {
          audio_url: "http://example.test/audio.wav",
          audio_metadata: { duration: 1 },
        }),
      "POST /v2/pre-recorded": (_req, res) =>
        json(res, 201, {
          id: "job-1",
          result_url: "http://example.test/v2/pre-recorded/job-1",
        }),
      "GET /v2/pre-recorded/job-1": (_req, res) => {
        polls += 1;
        json(
          res,
          200,
          polls < 2
            ? { id: "job-1", status: "processing" }
            : {
                id: "job-1",
                status: "done",
                result: {
                  metadata: {},
                  transcription: { full_transcript: "hello" },
                },
              },
        );
      },
    };

    const uploaded = await client
      .preRecordedV2()
      .uploadFile(new Blob(["audio-bytes"], { type: "audio/wav" }));
    expect(uploaded.audio_url).toBe("http://example.test/audio.wav");

    const created = await client
      .preRecordedV2()
      .create({ audio_url: uploaded.audio_url } as never);
    expect(created.id).toBe("job-1");

    const done = await client
      .preRecordedV2()
      .poll("job-1", { interval: 10, timeout: 4000 });
    expect(done.status).toBe("done");
    expect(polls).toBeGreaterThanOrEqual(2);
  }, 15000);

  it("reconnects across two websocket connections after a drop", async () => {
    onWsConnection = (socket) => {
      if (wsConnections === 1) {
        // Let the handshake finish so the SDK marks the socket open, then drop
        // it abnormally so the retry loop sees a 1006 and reconnects.
        setTimeout(() => socket.terminate(), 150);
      }
    };
    routes = {
      "POST /v2/live": (_req, res) =>
        json(res, 201, {
          id: "live-1",
          created_at: new Date().toISOString(),
          url: wsUrl,
        }),
    };

    const session = client.liveV2().startSession({
      model: "solaria-1",
      encoding: "wav/pcm",
      bit_depth: 16,
      sample_rate: 16000,
      channels: 1,
      endpointing: 0.3,
      maximum_duration_without_endpointing: 30,
      language_config: { languages: ["en"], code_switching: false },
      messages_config: {
        receive_partial_transcripts: false,
        receive_final_transcripts: true,
      },
    } as never);
    // The teardown terminates the sockets, and the SDK's close throws on an
    // already-closed socket, so swallow the emitted error here.
    session.on("error", () => {});

    await waitFor(() => wsConnections >= 2);
    expect(wsConnections).toBeGreaterThanOrEqual(2);
  }, 15000);
});
