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
  VOICE_ACCESS_SECRET?: string;
};

let cached:
  | { settings: readonly string[]; app: ReturnType<typeof createApp> }
  | undefined;
function application(env: Env) {
  const defaultTarget = env.POPPY_BASE_URL?.trim() || "https://poppylab.dev";
  const directoryUrl = env.POPPY_DIRECTORY_URL ?? "";
  const openAiApiKey = env.OPENAI_API_KEY ?? "";
  const typeSafeApiKey = env.TYPESAFE_API_KEY ?? "";
  const accessSecret = env.VOICE_ACCESS_SECRET ?? "";
  const settings = [
    defaultTarget,
    directoryUrl,
    openAiApiKey,
    typeSafeApiKey,
    accessSecret,
  ];
  if (cached && settings.every((v, i) => cached?.settings[i] === v))
    return cached.app;
  const app = createApp({
    defaultTarget,
    allowedTargets: [defaultTarget],
    ...(directoryUrl ? { directoryUrl } : {}),
    openAiApiKey,
    typeSafeApiKey,
    accessSecret,
    serveStaticAssets: false,
  });
  cached = { settings, app };
  return app;
}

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

    return application(env).fetch(request);
  },
};
