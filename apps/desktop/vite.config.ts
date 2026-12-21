import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import svgr from "vite-plugin-svgr";
import { vendorManualChunk } from "./scripts/vendor-manual-chunk.mjs";

const host = process.env.TAURI_DEV_HOST;
const GLADIA_BROWSER_PEERS = ["fs", "path", "undici", "ws"] as const;

// `node:`-prefixed builtins from the SDK resolve to the same stubs as their
// bare specifiers, so a bumped SDK switching import style cannot smuggle the
// Node transport into the CSP-governed webview bundle.
export const getGladiaBrowserPeer = (source: string) => {
  const specifier = source.startsWith("node:")
    ? source.slice("node:".length)
    : source;
  return GLADIA_BROWSER_PEERS.find(
    (peer) => specifier === peer || specifier.startsWith(`${peer}/`),
  );
};

// Matches the SDK package directory itself (`/@gladiaio/sdk/` or the
// package as a whole), not a sibling like `@gladiaio/sdk-extras`.
const GLADIA_SDK_PATH = /(?:^|[\\/])@gladiaio[\\/]sdk(?:$|[\\/])/;

export const isGladiaSdkModule = (importer: string | undefined): boolean =>
  importer !== undefined && GLADIA_SDK_PATH.test(importer);

// Gladia's isomorphic SDK contains guarded dynamic imports for Node-only
// file uploads and network fallbacks. Tauri always provides browser
// fetch/WebSocket and passes File objects, but Rollup would otherwise
// bundle optional `undici`/`ws` peers and externalize dozens of Node
// built-ins. Replace only imports originating inside the SDK, and fail the
// build if the SDK is in the graph but no stub applied: a bumped SDK that
// switches to `node:`-prefixed builtins would otherwise silently bundle
// `undici`/`ws` outside the CSP-governed webview transport.
const gladiaBrowserPeerStubs = (): Plugin => {
  let sawGladiaSdk = false;
  let appliedPeerStubs = 0;
  return {
    name: "gladia-browser-peer-stubs",
    enforce: "pre",
    buildStart() {
      sawGladiaSdk = false;
      appliedPeerStubs = 0;
    },
    resolveId(source, importer) {
      const fromSdk = isGladiaSdkModule(importer);
      sawGladiaSdk ||= fromSdk;
      const peer = getGladiaBrowserPeer(source);
      if (fromSdk && peer) {
        appliedPeerStubs += 1;
        return `\0gladia-browser-peer:${peer}`;
      }
      return null;
    },
    buildEnd() {
      if (sawGladiaSdk && appliedPeerStubs === 0) {
        throw new Error(
          "gladia-browser-peer-stubs: @gladiaio/sdk was bundled but no peer stub was applied; check getGladiaBrowserPeer against the SDK's current imports.",
        );
      }
    },
    load(id) {
      if (id === "\0gladia-browser-peer:undici") {
        return "export class Agent {}; export const setGlobalDispatcher = () => {};";
      }
      if (id === "\0gladia-browser-peer:ws") {
        return "export const WebSocket = globalThis.WebSocket;";
      }
      if (id === "\0gladia-browser-peer:fs") {
        return "export const readFileSync = () => { throw new Error('Node file uploads are unavailable in the desktop webview'); };";
      }
      if (id === "\0gladia-browser-peer:path") {
        return "export const basename = () => { throw new Error('Node paths are unavailable in the desktop webview'); };";
      }
      return null;
    },
  };
};

// https://vite.dev/config/
export default defineConfig(async ({ mode }) => {
  const { formatjsOverrideIdFn } = await import("./scripts/formatjs-id.mjs");
  const isBrowserPreview = mode === "preview";
  const previewAlias = (name: string) =>
    fileURLToPath(new URL(`./src/preview/tauri/${name}.ts`, import.meta.url));
  const realSidecarEntry = fileURLToPath(
    new URL("./src/sidecars/index.ts", import.meta.url),
  );
  const previewSidecarEntry = fileURLToPath(
    new URL("./src/preview/preview-sidecar.ts", import.meta.url),
  );

  return {
    // Absolute base so asset URLs resolve from any route path. The app uses
    // createBrowserRouter, so a relative base resolves ./assets/* under the
    // current route (/dashboard/assets/* at /dashboard/settings), which is a
    // path the custom protocol does not serve. Tauri answers it with
    // index.html, so the module script is rejected on its MIME type and the
    // window stays blank.
    base: "/",
    // The preview keeps production page modules but substitutes the narrow
    // native boundary. Aliases are enabled only in the explicit preview mode;
    // desktop and native test builds continue to import Tauri normally.
    resolve: {
      conditions:
        process.env.NODE_ENV === "production"
          ? ["import", "module", "browser", "default"]
          : ["development", "import", "module", "browser", "default"],
      alias: isBrowserPreview
        ? {
            "@tauri-apps/api/core": previewAlias("core"),
            "@tauri-apps/api/event": previewAlias("event"),
            "@tauri-apps/api/app": previewAlias("app"),
            "@tauri-apps/api/window": previewAlias("window"),
            "@tauri-apps/api/webviewWindow": previewAlias("webviewWindow"),
            "@tauri-apps/api/path": previewAlias("path"),
            "@tauri-apps/api/dpi": previewAlias("dpi"),
            "@tauri-apps/plugin-http": previewAlias("http"),
            "@tauri-apps/plugin-log": previewAlias("log"),
            "@tauri-apps/plugin-opener": previewAlias("opener"),
            "@tauri-apps/plugin-process": previewAlias("process"),
            "@tauri-apps/plugin-autostart": previewAlias("autostart"),
            "@tauri-apps/plugin-os": previewAlias("os"),
          }
        : undefined,
    },
    plugins: [
      ...(isBrowserPreview
        ? [
            {
              name: "browser-preview-sidecar",
              enforce: "pre" as const,
              async resolveId(source: string, importer: string | undefined) {
                if (!importer) return null;
                if (
                  !source.endsWith("/sidecars") &&
                  !source.endsWith("/sidecars/index") &&
                  !source.endsWith("/sidecars/index.ts")
                ) {
                  return null;
                }
                const resolved = await this.resolve(source, importer, {
                  skipSelf: true,
                });
                if (resolved?.id === realSidecarEntry) {
                  return previewSidecarEntry;
                }
                return null;
              },
            },
          ]
        : []),
      // Vite's dev server normally serves index.html at /. Keep preview.html
      // as the explicit entry file while routing the live-preview root there.
      {
        name: "browser-preview-entry",
        configureServer(server) {
          if (!isBrowserPreview) return;
          server.middlewares.use((request, _response, next) => {
            const requestedUrl = request.url ?? "/";
            const pathname = requestedUrl.split("?", 1)[0];
            const isPreviewRoute =
              pathname === "/" ||
              [
                "/dashboard",
                "/welcome",
                "/login",
                "/onboarding",
                "/composer",
              ].some(
                (route) =>
                  pathname === route || pathname.startsWith(`${route}/`),
              );
            if (isPreviewRoute) {
              request.url = `/preview.html${requestedUrl.slice(pathname.length)}`;
            }
            next();
          });
        },
      },
      gladiaBrowserPeerStubs(),
      react({
        babel: {
          plugins: [
            [
              "babel-plugin-formatjs",
              {
                overrideIdFn: (
                  id: string | undefined,
                  defaultMessage: string | undefined,
                  description: string | undefined,
                  filePath: string | undefined,
                ) =>
                  formatjsOverrideIdFn(
                    id,
                    defaultMessage,
                    description,
                    filePath,
                  ) ?? id,
                ast: true,
              },
            ],
          ],
        },
      }),
      svgr(),
      // Tauri v2 serves the release frontend from its own custom protocol
      // origin (`tauri://localhost`, or `http://tauri.localhost` on Windows).
      // The `asset:` protocol is separate and only covers scoped local files
      // such as recorded audio.
      //
      // This strips the `crossorigin` attribute Vite adds to module and preload
      // tags. Same-origin fetches do not need it, and the handler was seen
      // rejecting these loads and leaving a blank window, so the exact
      // mechanism behind that was never pinned down. Keep the strip on that
      // basis: it costs nothing, and removing it re-tests a blank window.
      // Strip only from <script>/<link> tags so inline strings are never touched.
      {
        name: "tauri-strip-crossorigin",
        transformIndexHtml(html) {
          // Strip crossorigin from real <script>/<link> opening tags only. The
          // `(?=[\s/>])` after the tag name ignores <script-foo>, and the
          // trailing `(?=[\s/>])` keeps attribute-like substrings (e.g.
          // crossoriginness) untouched. One linear pattern (no nested
          // quantifiers, no alternation) keeps SonarCloud's complexity and
          // backtracking checks quiet.
          return html.replace(
            /((?:<(?:script|link)(?=[\s/>])[^>]*?))\scrossorigin( ?= ?[^\s>]*)?(?=[\s/>])/gi,
            "$1",
          );
        },
      },
    ],
    clearScreen: false,
    build: {
      rollupOptions: {
        input: isBrowserPreview
          ? fileURLToPath(new URL("./preview.html", import.meta.url))
          : undefined,
        output: {
          // Split heavy vendors out of the app bundle. React-family packages
          // that read React at module-init time stay in the React chunk —
          // a dedicated intl chunk crashed startup with
          // `Cannot read properties of undefined (reading 'Fragment')`.
          manualChunks: vendorManualChunk,
        },
      },
    },
    preview: isBrowserPreview
      ? {
          host: "0.0.0.0",
          allowedHosts: [".e2b.app"],
        }
      : undefined,
    server: {
      port: 1420,
      strictPort: true,
      host: isBrowserPreview ? "0.0.0.0" : host || false,
      // The Arena preview is served from a generated e2b.app host.
      allowedHosts: isBrowserPreview ? [".e2b.app"] : undefined,
      hmr:
        host && !isBrowserPreview
          ? {
              protocol: "ws",
              host,
              port: 1421,
            }
          : undefined,
      watch: {
        ignored: ["**/src-tauri/**"],
      },
    },
  };
});
