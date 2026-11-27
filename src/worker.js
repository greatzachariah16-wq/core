import { DurableObject } from "cloudflare:workers";

const PORT = 3000;
const INACTIVITY_TIMEOUT_MS = 10 * 60 * 1000;

export class CineProContainer extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.starting = undefined;

    if (ctx.container.running) {
      void ctx.blockConcurrencyWhile(() =>
        ctx.container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS),
      );
    }
  }

  async fetch(request) {
    this.starting ??= this.startAndWaitForReady().finally(() => {
      this.starting = undefined;
    });
    await this.starting;

    const url = new URL(request.url);
    url.protocol = "http:";
    url.hostname = "container";
    url.port = String(PORT);

    const forwarded = new Request(url, request);
    forwarded.headers.delete("host");

    return this.ctx.container.getTcpPort(PORT).fetch(forwarded);
  }

  async startAndWaitForReady() {
    const container = this.ctx.container;

    if (!this.env.TMDB_API_KEY) {
      throw new Error("TMDB_API_KEY is not configured for CinePro Core.");
    }

    if (!container.running) {
      container.start({
        enableInternet: true,
        env: {
          HOST: "0.0.0.0",
          PORT: String(PORT),
          NODE_ENV: "production",
          CACHE_TYPE: "memory",
          STREMIO_ADDON: "true",
          CORS_ORIGIN: "*",
          MCP_ENABLED: "true",
          TMDB_API_KEY: this.env.TMDB_API_KEY,
        },
      });
    }

    await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);

    const port = container.getTcpPort(PORT);
    let lastError;

    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        const response = await port.fetch("http://container/", {
          signal: AbortSignal.timeout(1000),
        });
        await response.body?.cancel();
        return;
      } catch (error) {
        lastError = error;
        await scheduler.wait(200);
      }
    }

    throw new Error("CinePro Core container did not become ready on port 3000.", {
      cause: lastError,
    });
  }
}

export default {
  async fetch(request, env) {
    const container = env.CINEPRO_CONTAINER.getByName("cinepro-core");
    return container.fetch(request);
  },
};
