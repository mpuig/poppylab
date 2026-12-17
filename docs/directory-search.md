# Directory search (`/api/directory`)

Playground and Voice can search an external directory of Poppy 1.0 services by name or task (for example, `flights` or `grocery`) so a user can discover a Company's origin without typing a URL by hand.

## How it works

1. In the playground, choosing **Search directory** submits an explicit query to `POST /api/directory` (`apps/playground/app/api/directory/route.ts`).
2. The route forwards **only** the query string to `{POPPY_DIRECTORY_URL}/v1/discover`:

   ```json
   {
     "intent": "flights",
     "requirements": { "protocol": "1.0" },
     "limit": 8
   }
   ```

3. Selecting a result only fills in the Company address. Connecting still runs standard Poppy discovery (`/.well-known/poppy.json`) and asks for the user's own consent on any sign-in.

Voice exposes the same directory search through its server proxy (`POPPY_DIRECTORY_URL` in `apps/voice-demo/wrangler.toml`, targeting `https://search.poppylab.dev`).

## Privacy and validation boundaries

- **Explicit search only:** `/api/directory` never forwards conversation history, connected Companies, cookies, visitor IDs or OAuth access tokens.
- **Input validation:** `intent` must be a non-empty string of at most 300 characters (`400 Invalid search.` otherwise).
- **Transport:** `POST` with `redirect: "error"` and a 6-second timeout.
- **Output sanitization:** Each returned service must have a string `name` and an exact `https:` `origin` (`url.protocol === "https:" && url.origin === s.origin`); entries with non-HTTPS URLs, paths, queries, fragments or credentials are dropped. `name` is truncated to 120 characters, `summary` to 180 characters, and `channels` is filtered to strings.
- **Untrusted external services:** Directory results can point to real external services, not only the five fictional lab Companies. Check the domain before connecting.

## Configuration

| Environment                     | `POPPY_DIRECTORY_URL`                                                                | Behavior when unset                                         |
| ------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| Local development (`NODE_ENV`)  | Optional; defaults to `http://localhost:4700` in `apps/playground/app/api/directory` | Calls `http://localhost:4700/v1/discover`                   |
| Deployed Playground (`Workers`) | Set as a Worker var in `apps/playground/wrangler.toml`                               | Returns `503 {"error": "Directory is not configured."}`     |
| Deployed Voice (`Workers`)      | Set in `apps/voice-demo/wrangler.toml` (`https://search.poppylab.dev`)               | Directory search tool disabled when `directoryUrl` is empty |
