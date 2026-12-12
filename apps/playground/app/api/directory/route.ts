// Forward only an explicit search, never the conversation, cookies or access tokens.
export async function POST(request: Request) {
  const base =
    process.env.POPPY_DIRECTORY_URL ||
    (process.env.NODE_ENV === "development" ? "http://localhost:4700" : "");
  if (!base)
    return Response.json(
      { error: "Directory is not configured." },
      { status: 503 },
    );
  const body = await request.json().catch(() => null);
  if (
    typeof body?.intent !== "string" ||
    !body.intent.trim() ||
    body.intent.length > 300
  )
    return Response.json({ error: "Invalid search." }, { status: 400 });
  try {
    const result = await fetch(new URL("/v1/discover", base), {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        intent: body.intent.trim(),
        requirements: { protocol: "1.0" },
        limit: 8,
      }),
      signal: AbortSignal.timeout(6000),
    });
    if (!result.ok) throw Error();
    const { services } = await result.json();
    return Response.json({
      services: services.flatMap(
        (s: {
          name: string;
          origin: string;
          summary: string;
          channels: string[];
        }) => {
          if (
            typeof s?.name !== "string" ||
            typeof s.origin !== "string" ||
            !URL.canParse(s.origin)
          )
            return [];
          const url = new URL(s.origin);
          if (url.protocol !== "https:" || url.origin !== s.origin) return [];
          return [
            {
              name: s.name.slice(0, 120),
              origin: url.origin,
              summary:
                typeof s.summary === "string" ? s.summary.slice(0, 180) : "",
              channels: Array.isArray(s.channels)
                ? s.channels.filter((c) => typeof c === "string")
                : [],
            },
          ];
        },
      ),
    });
  } catch {
    return Response.json({ error: "Directory unavailable." }, { status: 502 });
  }
}
