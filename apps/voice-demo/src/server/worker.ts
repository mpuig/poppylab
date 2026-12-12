import { createApp } from "./app.ts";

type AssetsBinding = {
  fetch(request: Request | string): Promise<Response>;
};

type Env = {
  ASSETS: AssetsBinding;
  POPPY_BASE_URL?: string;
  POPPY_DIRECTORY_URL?: string;
  OPENAI_API_KEY?: string;
  TYPESAFE_API_KEY?: string;
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/assets/")) {
      const file = url.pathname.slice("/assets/".length);
      if (/^[a-zA-Z0-9._-]+$/.test(file)) {
        const assetUrl = new URL(`/${file}`, url.origin);
        return env.ASSETS.fetch(new Request(assetUrl.toString(), request));
      }
      return new Response("Not Found", { status: 404 });
    }

    const defaultTarget = env.POPPY_BASE_URL?.trim() || "https://poppylab.dev";
    const app = createApp({
      defaultTarget,
      allowedTargets: [defaultTarget],
      ...(env.POPPY_DIRECTORY_URL
        ? { directoryUrl: env.POPPY_DIRECTORY_URL }
        : {}),
      ...(env.OPENAI_API_KEY ? { openAiApiKey: env.OPENAI_API_KEY } : {}),
      ...(env.TYPESAFE_API_KEY ? { typeSafeApiKey: env.TYPESAFE_API_KEY } : {}),
      serveStaticAssets: false,
    });
    return app.fetch(request);
  },
};
