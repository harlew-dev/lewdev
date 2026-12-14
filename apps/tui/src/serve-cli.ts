/**
 * `lewdev serve`: the web UI for this machine. Prints a one-run login link;
 * the browser trades it for a session cookie.
 */
import {
  describeError,
  extractProfileFlag,
  LewdevApi,
  loadConfig,
  setActiveProfile,
} from "@lewdev/core";
import { DEFAULT_PORT, serve, type WebAssets } from "@lewdev/server";

import { backgroundPluginUpdates, createPluginHost, startPluginHost } from "./plugin-host";
import { VERSION } from "./version";

export const SERVE_HELP = `Web UI:
  lewdev serve                       Serve the web UI on http://127.0.0.1:${DEFAULT_PORT}
    --port <n>                       Another port (0 picks a free one)
    --host <addr>                    127.0.0.1 (default), localhost or ::1
    --open                           Open the login link in your browser`;

async function webAssets(): Promise<WebAssets> {
  try {
    return (await import("lewdev-web-assets")).default;
  } catch {
    // Running from source: bundle the web UI now. The path is built at run
    // time so the compiled binary doesn't try to include the bundler.
    const builder = ["..", "..", "web", "build.ts"].join("/");
    const { buildWeb } = (await import(new URL(builder, import.meta.url).href)) as {
      buildWeb(options?: { minify?: boolean }): Promise<WebAssets>;
    };
    return buildWeb({ minify: false });
  }
}

function openBrowser(url: string): void {
  const command =
    process.platform === "darwin"
      ? ["open", url]
      : process.platform === "win32"
        ? ["rundll32", "url.dll,FileProtocolHandler", url]
        : ["xdg-open", url];
  try {
    Bun.spawn(command, { stdio: ["ignore", "ignore", "ignore"] }).unref();
  } catch {
    // Printing the link is enough.
  }
}

export async function runServe(args: string[]): Promise<number> {
  const parsed = extractProfileFlag(args);
  let port = DEFAULT_PORT;
  let hostname = "127.0.0.1";
  let open = false;
  for (let i = 0; i < parsed.args.length; i++) {
    const arg = parsed.args[i];
    if (arg === "--port") {
      port = Number(parsed.args[++i]);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        console.error("--port takes a number from 0 to 65535.");
        return 1;
      }
    } else if (arg === "--host") {
      hostname = parsed.args[++i] ?? "";
    } else if (arg === "--open") {
      open = true;
    } else {
      console.error(`Unknown option: ${arg}\n\n${SERVE_HELP}`);
      return 1;
    }
  }

  try {
    // One API client and plugin host per profile; switching builds new ones.
    const build = async (profileName: string | undefined) => {
      const loaded = await loadConfig(
        process.env,
        profileName === undefined ? {} : { profile: profileName },
      );
      const api = loaded.config ? LewdevApi.fromConfig(loaded.config) : null;
      const profile = loaded.config
        ? { name: loaded.profile ?? "default", apiUrl: loaded.config.apiUrl }
        : null;
      const host = createPluginHost({ api, profile });
      const started = await startPluginHost(host);
      host.addUi({ toast: (toast) => console.error(`[${toast.tone ?? "info"}] ${toast.message}`) });
      return { host, api, profile, ...started };
    };
    const first = await build(parsed.profile);
    const { api, profile, infos, promoted } = first;
    const assets = await webAssets();
    const server = await serve({
      host: first.host,
      api,
      version: VERSION,
      profile,
      assets,
      port,
      hostname,
      switchProfile: async (name) => {
        // Like the TUI: the profile picked here is the one lewdev starts with next.
        await setActiveProfile(name);
        const next = await build(name);
        console.log(`  Switched to profile ${next.profile?.name ?? name}.`);
        return { host: next.host, api: next.api, profile: next.profile };
      },
    });

    console.log(`lewdev ${VERSION} web UI`);
    console.log(`  Open: ${server.loginUrl}`);
    console.log("  This link signs a browser in until you stop lewdev serve. Don't share it.");
    if (!api) console.log("  lewdev has no AerolVM server set up; run lewdev to add one.");
    if (promoted.length > 0) console.log(`  Updated plugins: ${promoted.join(", ")}`);
    const failed = infos.filter((info) => info.state === "failed");
    for (const info of failed)
      console.log(`  Plugin ${info.id} didn't load: ${info.reason ?? "unknown error"}`);
    console.log("  Press Ctrl+C to stop.");
    if (open) openBrowser(server.loginUrl);
    void backgroundPluginUpdates(first.host).then((updates) => {
      for (const update of updates)
        console.log(`  Plugin update: ${update.id} ${update.current} → ${update.latest}`);
    });

    await new Promise<void>((resolve) => {
      const stop = () => resolve();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
    console.log("\nStopping…");
    const host = server.host;
    await server.stop();
    await host.dispose();
    return 0;
  } catch (error) {
    console.error(describeError(error));
    return 1;
  }
}
