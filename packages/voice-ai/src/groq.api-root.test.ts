import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  groqGenerateTextResponse,
  groqStreamChat,
  groqTestIntegration,
  groqTranscribeAudio,
} from "./groq.utils";

// Proves the offline route for the live-provider class: a caller-supplied API
// root sends every Groq request to a local OpenAI-compatible stub, so the
// transport, abort and malformed-response paths are exercised without a key.

type Recorded = {
  method: string;
  url: string;
  authorization: string | undefined;
  body: string;
};

const sse = (payload: unknown) => `data: ${JSON.stringify(payload)}\n\n`;

const stub = async (): Promise<{
  server: Server;
  requests: Recorded[];
  apiRoot: string;
}> => {
  const requests: Recorded[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      body += chunk;
    });
    req.on("end", () => {
      requests.push({
        method: req.method ?? "",
        url: req.url ?? "",
        authorization: req.headers.authorization,
        body,
      });
      const json = (payload: unknown) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      const streaming = (() => {
        try {
          return (JSON.parse(body) as { stream?: boolean }).stream === true;
        } catch {
          return false;
        }
      })();
      if (req.url === "/openai/v1/chat/completions" && streaming) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          sse({
            model: "stub-model",
            choices: [
              {
                index: 0,
                delta: { role: "assistant", content: "stub " },
                finish_reason: null,
              },
            ],
          }),
        );
        res.write(
          sse({
            model: "stub-model",
            choices: [
              { index: 0, delta: { content: "reply" }, finish_reason: null },
            ],
          }),
        );
        res.write(
          sse({
            model: "stub-model",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          }),
        );
        // Usage rides a final chunk with no choices, as every OpenAI-compatible
        // provider sends it when `include_usage` is set.
        res.write(
          sse({
            model: "stub-model",
            choices: [],
            usage: { prompt_tokens: 5, completion_tokens: 2 },
          }),
        );
        res.end("data: [DONE]\n\n");
        return;
      }
      if (req.url === "/openai/v1/chat/completions") {
        json({
          id: "c1",
          object: "chat.completion",
          created: 0,
          model: "stub-model",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "stub answer" },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
        });
        return;
      }
      if (req.url === "/openai/v1/audio/transcriptions") {
        json({
          text: "stub transcript",
          segments: [{ id: 0, start: 0, end: 1, text: "stub transcript" }],
        });
        return;
      }
      if (req.url === "/openai/v1/models") {
        json({ object: "list", data: [] });
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: `unexpected ${req.url}` } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return { server, requests, apiRoot: `http://127.0.0.1:${port}` };
};

const open: Server[] = [];

afterEach(async () => {
  await Promise.all(
    open.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  );
});

describe("groq API root override", () => {
  it("routes the streaming chat to the stub and parses its deltas", async () => {
    const { server, requests, apiRoot } = await stub();
    open.push(server);

    const events = [];
    for await (const event of groqStreamChat({
      apiKey: "gsk" + "_test",
      model: "stub-model",
      input: { messages: [{ role: "user", content: "hello" }] },
      apiRoot,
    })) {
      events.push(event);
    }

    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe("POST");
    expect(requests[0].url).toBe("/openai/v1/chat/completions");
    expect(requests[0].authorization).toBe("Bearer gsk_test");
    expect(events).toEqual([
      { type: "text-delta", text: "stub " },
      { type: "text-delta", text: "reply" },
      {
        type: "finish",
        finishReason: "stop",
        usage: { promptTokens: 5, completionTokens: 2 },
        modelId: "stub-model",
      },
    ]);
  });

  it("routes the non-streaming chat to the stub", async () => {
    const { server, requests, apiRoot } = await stub();
    open.push(server);

    const result = await groqGenerateTextResponse({
      apiKey: "gsk" + "_test",
      prompt: "hello",
      apiRoot,
    });

    expect(result).toEqual({ text: "stub answer", tokensUsed: 7 });
    expect(requests[0].url).toBe("/openai/v1/chat/completions");
  });

  it("routes transcription to the stub as a multipart upload", async () => {
    const { server, requests, apiRoot } = await stub();
    open.push(server);

    const result = await groqTranscribeAudio({
      apiKey: "gsk" + "_test",
      blob: new ArrayBuffer(8),
      ext: "wav",
      apiRoot,
    });

    expect(result.text).toBe("stub transcript");
    expect(requests[0].url).toBe("/openai/v1/audio/transcriptions");
    expect(requests[0].body).toContain('name="model"');
    expect(requests[0].body).toContain("whisper-large-v3-turbo");
  });

  it("routes the key test to the stub model list", async () => {
    const { server, requests, apiRoot } = await stub();
    open.push(server);

    await expect(
      groqTestIntegration({ apiKey: "gsk" + "_test", apiRoot }),
    ).resolves.toBe(true);
    expect(requests[0].method).toBe("GET");
    expect(requests[0].url).toBe("/openai/v1/models");
  });

  it("rejects a root that is not an absolute http or https URL", async () => {
    for (const apiRoot of ["ftp://example.com", "localhost:1234", "/v1"]) {
      await expect(
        groqGenerateTextResponse({
          apiKey: "gsk" + "_test",
          prompt: "hello",
          apiRoot,
        }),
      ).rejects.toThrow(/absolute http or https URL/);
    }
  });

  it("rejects a root that carries a query or a fragment", async () => {
    for (const apiRoot of [
      "http://127.0.0.1:4321/?debug",
      "http://127.0.0.1:4321/#debug",
    ]) {
      await expect(
        groqGenerateTextResponse({
          apiKey: "gsk" + "_test",
          prompt: "hello",
          apiRoot,
        }),
      ).rejects.toThrow(/without a query or fragment/);
    }
  });

  it("normalises a root before the client uses it", async () => {
    const { server, requests, apiRoot } = await stub();
    open.push(server);

    await expect(
      groqTestIntegration({ apiKey: "gsk" + "_test", apiRoot: `${apiRoot}/ ` }),
    ).resolves.toBe(true);
    expect(requests[0].url).toBe("/openai/v1/models");
  });
});
