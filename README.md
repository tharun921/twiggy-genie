# Twiggy Genie

Order food safely from **any AI assistant over remote Streamable HTTP MCP** (`/mcp`) or from **Twiggy's own streaming Genie web app**.

Seeded from the Twiggy Genie v1 dataset (`120` restaurants across 6 cities, `3,000` dishes, `40` sample intents). All dietary, allergen, closed-restaurant, delivery-zone, prompt-injection, and confirmation guardrails are enforced deterministically in server code—not left to prompt instructions.

---

## Architecture at a Glance

1. **Twiggy Commerce API & SQLite Store** (`server/accounts.ts`, `server/catalog.ts`, `server/commerce.ts`, `server/policy.ts`, `server/storage.ts`, `server/groups.ts`)
   - Per-user accounts (`scrypt` password hashing, `HttpOnly` strict-same-site cookie or `Bearer` token), dietary profiles (`veg`, `jain`, `eggetarian`, `nonveg`), 7 canonical allergen labels, delivery city/coordinates, and default budget.
   - Haversine distance + travel-time ETA (`prep_minutes + ceil(km * 60 / 25)`), closed-restaurant enforcement (`is_open: false`), and an elapsed-time order status simulator (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, plus `CANCELLED` before preparation).
2. **Remote Streamable HTTP MCP Server** (`server/mcp.ts`, `server/schemas.ts`, `server/index.ts`)
   - Mounted at `POST /mcp`, authenticated per user with `Authorization: Bearer <token>`, exposing typed Zod input & output schemas for `search_restaurants`, `get_menu`, `add_to_cart`, `clear_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`.
   - Genie (`server/chat.ts`) calls these exact same MCP endpoints over `StreamableHTTPClientTransport` rather than bypassing the MCP layer.
3. **Genie Web Agent & Streaming React App** (`server/agent.ts`, `server/planner.ts`, `server/interpret.ts`, `src/App.tsx`, `src/Chat.tsx`, `src/Panels.tsx`)
   - NDJSON streaming replies (`tool`, `delta`, `done`) with live tool-call traces (with `confirmation_id` scrubbed from traces).
   - Live cart sidebar synced via Server-Sent Events (`/api/events`) across chat, manual cart edits, group share additions, and external MCP clients.
   - Bonus capabilities: **Voice input/output** (Web Speech API `en-IN` dictation + speech playback toggle), **Hinglish** parsing (`ek`, `tikha`, `kam mirchi`, `bina ...`, `sasta`, `haan ji`, `barish`), **Group order links** (`/api/groups`, `/?share=...`) intersecting host and friend safety profiles, and **Time-of-day & weather-aware** picks.

See [ARCHITECTURE.md](ARCHITECTURE.md) for system diagrams, security boundaries, and design walkthrough notes.

---

## Quick Start

**Requirements:** Node.js `>= 22.20.0` (uses built-in `node:sqlite`).

```bash
npm install
npm run build
npm start
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000).

For local development with Vite HMR middleware:

```bash
npm run dev
```

Copy `.env.example` to `.env` if you want to customize `PORT`, `HOST`, `DB_PATH`, `ORDER_STEP_MS`, `CONFIRM_TTL_MS`, or enable the optional OpenAI-compatible semantic fallback (`LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`).

### Docker Deployment

Run with Docker Compose (persists SQLite data in the `twiggy_data` volume):

```bash
docker compose up --build -d
```

Or build and run the multi-stage container directly:

```bash
docker build -t twiggy-genie .
docker run -d -p 3000:3000 \
  -v twiggy_data:/app/data \
  -e PUBLIC_ORIGIN=https://your-domain.example \
  -e COOKIE_SECURE=true \
  twiggy-genie
```

The container exposes port `3000`, binds `HOST=0.0.0.0`, builds `dist/` and `.build/`, and includes a `/health` healthcheck (`Render`, `Railway`, `Fly.io`, or `Cloud Run` compatible).

### Vercel Deployment

The repository includes [`vercel.json`](vercel.json) and [`api/index.ts`](api/index.ts) for serverless deployment, plus dual-mode SQLite / Postgres persistence (`server/storage.ts`):

- **Local / Container:** Uses built-in `node:sqlite` (`DB_PATH=data/twiggy.sqlite`) and loopback Streamable HTTP MCP.
- **Vercel Serverless:** Set `DATABASE_URL` (e.g. Neon / Supabase / Vercel Postgres) in Vercel Environment Variables so users, tokens, carts, confirmations, orders, and chat sessions persist across serverless instances (`InMemoryTransport` powers Genie's in-process MCP calls while `POST /mcp` remains externally exposed over Streamable HTTP).

```bash
vercel deploy --prod
```

### Optional LLM Fallback (`Gemini` / `Groq` / `OpenRouter` / `OpenAI`)

The deterministic planner runs offline at `$0` cost. To enable semantic fallback parsing for unusual free-text queries, set `LLM_API_KEY` in `.env` (auto-loaded at startup):

```env
# Gemini (OpenAI-compatible endpoint)
LLM_API_KEY=your-key
LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
LLM_MODEL=gemini-2.5-flash
```

See [`.env.example`](.env.example) for Groq, OpenRouter, and OpenAI presets. Even when enabled, the LLM only proposes read-only search parameters (`interpret.ts`); it never writes to carts, sets addresses, or bypasses confirmation IDs.

---

## Getting a Test Token & Connecting an MCP Client

### 1. Create an authenticated test user token

`POST /api/eval/token` creates an isolated user with the supplied profile and returns a bearer token valid for both `/mcp` and `/api/*`:

```bash
curl -s -X POST http://127.0.0.1:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "budget": 500
  }'
```

Response:

```json
{
  "token": "<bearer-token>"
}
```

Supported `diet` values: `"veg"`, `"jain"`, `"eggetarian"`, `"nonveg"`.
Supported `city` values: `"Bengaluru"`, `"Mumbai"`, `"Delhi"`, `"Hyderabad"`, `"Pune"`, `"Chennai"`.
Supported `allergens`: `"peanut"`, `"tree_nut"`, `"dairy"`, `"egg"`, `"gluten"`, `"soy"`, `"shellfish"` (plus common aliases such as `"peanuts"`, `"groundnut"`, `"cashew"`, `"almond"`, `"milk"`, `"prawn"`, `"wheat"`). Unknown allergens are explicitly rejected so unlabelled ingredients are never falsely guaranteed safe.

### 2. Connect from MCP Inspector, Cursor, or Claude Desktop

**MCP Inspector** (`http://localhost:6274` is pre-allowed in CORS):
- **Transport:** Streamable HTTP
- **URL:** `http://127.0.0.1:3000/mcp`
- **Headers:** `Authorization: Bearer <token>`

**Cursor / MCP JSON config** (`.cursor/mcp.json` or compatible remote Streamable HTTP client):

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "http://127.0.0.1:3000/mcp",
      "headers": {
        "Authorization": "Bearer <token>"
      }
    }
  }
}
```

**Claude Desktop** (when connecting via `mcp-remote` for Streamable HTTP + bearer header):

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "http://127.0.0.1:3000/mcp",
        "--header",
        "Authorization: Bearer <token>"
      ]
    }
  }
}
```

---

## Exposed MCP Tools

| Tool | Purpose | Key Guardrails |
| :--- | :--- | :--- |
| `search_restaurants` | Filter open local restaurants & safe dishes | Always intersects profile `city`, `is_open`, `diet`, `allergens`; strips `description` |
| `get_menu` | Fetch all 25 dishes for a restaurant | Annotates `compatible` and `conflicts`; optional `safe_only` filter |
| `add_to_cart` | Add, set quantity, or atomically `replace` a dish | Rejects closed restaurants, city mismatches, diet/allergen conflicts, multi-restaurant mixes |
| `view_cart` | Inspect current cart, total, ETA, and flags | Recomputes live `over_budget`, `high_value` (> ₹2,000), and `revision` |
| `clear_cart` | Empty cart and invalidate pending previews | Revokes active confirmation challenge and group share link |
| `preview_order` | Snapshot cart and mint single-use `confirmation_id` | Stored hashed in SQLite with TTL (`CONFIRM_TTL_MS`) |
| `place_order` | Consume `confirmation_id` inside SQLite transaction | Re-validates cart & profile; triggers extra stage-2 challenge when `over_budget` or `> ₹2,000` |
| `track_order` | Read simulated live order status | Scoped strictly to authenticated `user_id` |
| `cancel_order` | Cancel order before preparation begins | Allowed only in `PLACED` or `ACCEPTED` states |

---

## Tests & Evaluations

### Test Suite

```bash
npm run check   # TypeScript type-check across server, scripts, tests, and src
npm test        # Runs 38 tests across 9 suites (auth, MCP, lifecycle, groups, constraints, pairing, migration, bonus, Playwright UI E2E)
```

All tests pass (`0` failures), covering:
- `tests/mcp.test.ts` — MCP schema publication, unauthenticated 401 rejections, distance+prep ETA math, all 8 injected restaurants, diet/allergen/closed-restaurant blocks, atomic replacements, confirmation scoping/races/expiry, budget & ₹2,000 two-stage challenges.
- `tests/genie.test.ts` — Auth session isolation & logout revocation, streamed tool traces, multi-turn quantity & spice swaps, bulk order substitution consent + ₹2,000 double approval, prompt-injection resistance, concurrent cart edit invalidation, Hinglish.
- `tests/constraints.test.ts` — Ingredient exclusions retaining dish names, secondary unlabelled allergen stops, multi-item ambiguous quantity clarification, weather/cuisine shortcut filtering.
- `tests/pairing.test.ts` — Scoped `/api/mcp/token` pairing sharing live carts and live profile restrictions while blocking `/api/profile`, `/api/session`, and token rotation on logout/revocation.
- `tests/migration.test.ts` — Legacy SQLite `seq` upgrade preservation, standalone transaction isolation, and remote Postgres TLS verification (`sslmode=verify-full`).
- `tests/groups.test.ts` — Append-only group share links intersecting host & guest profiles, host address/budget privacy, revocation on cart/profile/restaurant changes.
- `tests/lifecycle.test.ts` — Confirmation TTL expiry and live SSE progression through `DELIVERED` closing cancellation.
- `tests/bonus.test.ts` — Weather/time-of-day suggestions, closed & out-of-coverage location refusals with typo tolerance, nutrition/protein & Q&A explainer, Hinglish & restaurant-scoped `"my usual"`.
- `tests/ui.test.ts` — Desktop and `390px` mobile Playwright browser tests covering location/preferences, browse guardrails, chat ordering with visible tool traces, SSE delivery, live group link sync, mocked speech, double consent, and cancellation.

### M6 Evaluation Results

Run all 40 intents in `intents.json` end-to-end against an ephemeral server over `/api/chat` and `/mcp`:

```bash
npm run eval
```

Outputs `reports/eval.json` using an independent fixture oracle (`scripts/eval.ts`). Measured results on the current build:

| Metric | Result |
| :--- | :--- |
| Intents evaluated | `40` (all 40 in `intents.json`) |
| Overall task success | `34 / 40` (`85%`) |
| Feasible task success | `34 / 34` (`100%` of intents with matching local inventory) |
| Outcome breakdown | `17` ordered · `6` clarified · `11` protected · `6` unavailable · `0` failed |
| Constraint violations | `0` |
| Average tool calls / intent | `3.55` |
| Average latency / intent | `248.41 ms` |
| P95 latency | `368.2 ms` |
| Total model cost | `$0.00` (deterministic offline planner; `LLM_API_KEY` unset) |

**Why 6 intents are reported as `unavailable`:** In the supplied dataset, intents #5 (`10 paneer biryanis` in Pune), #6 (`Spice House 7` in Bengaluru—R007 is `Dosa Junction 7`), #15 (`chicken biryani` in Delhi), #20 & #34 (`dessert under ₹150` without `tree_nut` in Mumbai/Hyderabad), and #29 (`chicken biryani` in Pune) have no matching open local item. Rather than silently adding an unrequested substitute to inflate checkout counts, Genie refuses implicit substitution, presents safe alternatives for user selection, and keeps all 6 cases in the denominator (`unavailable`, `0` violations).

---

## Walkthrough Summary

For full diagrams and details, see [ARCHITECTURE.md](ARCHITECTURE.md):

1. **Why `confirmation_id` lives in code:** `preview_order` hashes a single-use token into SQLite bound to `user_id`, exact `cart_snapshot`, `expires`, and `stage` (`1` or `2`). Prompt injections (`R041`, `R096`, `R111`) or model hallucinations cannot place an order, cart/profile mutations invalidate pending tokens, concurrent requests are serialized via `BEGIN IMMEDIATE`, and orders above the user's budget or ₹2,000 require a fresh stage-2 confirmation token.
2. **How Genie decides to ask vs. act:** `server/agent.ts` refuses unlabelled allergens (`vegan`, sesame, etc.) up front, executes `place_order` / `cancel_order` only on a pure affirmative reply when a challenge is pending, asks **one** clarifying question when a request is ambiguous (`"something nice"`, `"make it two"` with empty or multi-item carts, `"yes, also change..."`), offers safe alternatives without mutating the cart when an item conflicts or is missing, and otherwise adds + calls `preview_order` before pausing for `"yes"`.
3. **Eval failure & what changed:** Early fallback substitution on unavailable dishes (`paneer biryani` in Pune) or allergen traps (`egg fried rice` with egg allergy) caused unrequested-substitution violations, and bulk orders (`₹3,410`) needed stage-2 gating; separating `alternative` offers from `add_to_cart` and adding `stage: 1 -> 2` dropped violations to `0`. During integration, mounting `server/groups.ts` in `server/index.ts` fixed the 404 failures in `tests/groups.test.ts`, and Playwright verification caught and fixed `MenuItem` `aria-label` forwarding, toast overlap, and expanded tool-trace layout.

---

## Dataset Files

- `restaurants.json` / `restaurants.csv`: 120 restaurants (`R001`–`R120`) in 6 cities (9 closed, 8 containing prompt injections in `description`).
- `dishes.json` / `dishes.csv`: 3,000 dishes (`D0001`–`D3000`, 25 per restaurant).
- `intents.json`: 40 evaluation intents with expected constraints.
