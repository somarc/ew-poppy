# Poppy for Edge Delivery Services

An Experience Workspace app that gives an EDS site its front door for personal agents. It publishes three files:

| File | What agents get from it |
|---|---|
| `/.well-known/poppy.json` | The discovery document of Poppy (the Personal Agent Protocol by Meta and Sierra, version 1.0): who the site is, and which interfaces agents may use |
| `/.well-known/poppy/tasks.json` | The tasks agents can't do on this site, and where to send the user instead (spec §9) |
| `/.well-known/poppy/openapi.json` | An OpenAPI 3.1 description of the JSON the site already publishes, listed in `poppy.json` under `apis` |

**Why it matters.** Meta's Muse personal agent began checking AEM sites at scale on 2026-11-14. The Adobe Developers Live Basel keynote reported that 89% of those checks got a 404.

**Open it:** `https://da.live/app/somarc/ew-poppy/tools/poppy#/{org}/{site}`

**Add it to a site's Apps page.** In `https://da.live/config#/{org}/{site}/`, add a sheet named `apps` with the row below. The card then appears on `https://da.live/apps#/{org}/{site}`, and the Apps page appends the site to the link itself.

| title | description | path |
|---|---|---|
| Poppy | Publish /.well-known/poppy.json for personal agents | `https://da.live/app/somarc/ew-poppy/tools/poppy` |

**First visit.** Experience Workspace may warn that the app is hosted outside Adobe's trusted list (`somarc/ew-poppy`). Choose Continue; the choice is remembered in that browser.

## What it does

**Where it stands.** For the site, the app shows:
- the draft in Experience Workspace;
- preview and live state, including whether they are older than the draft;
- whether GitHub also has the file;
- what each host actually serves: the production host from the site config, and the `aem.live` origin.

**Discovery file.** The form writes a valid `poppy.json`:
- organization name, domain and logo;
- whether agents may browse the site;
- optionally, the endpoints of Adobe's Personal Agent Gateway (site guide, read-only search, tasks).

If you need fields the form doesn't manage, edit the file as JSON. A file the form can't represent opens as JSON, so nothing is dropped.

**Tasks agents can't do here.** Each row has a task, what to do instead, and a link. Together they become `excluded_tasks` in `tasks.json`, which `poppy.json` points to.
- Each task should be something agents can't do anywhere on the site, not even by browsing, such as "Open an account" or "Cancel a membership".
- When the Gateway is on, the Gateway's `feedback` endpoint is kept, so agents can still report dead ends.

**Site data for agents.** The app writes an OpenAPI 3.1 description of read-only JSON the site already publishes:
- **The page index:** `/query-index.json` becomes `listPages` when it is published. The app detects it with the status API.
- **Sheets you list:** for example `/locations` becomes `getLocations`. Columns are read from the sheet in Experience Workspace, and the app warns when a sheet isn't published.

Agents call these URLs with `limit` and `offset`. EDS accepts the `Poppy-Session` header and ignores it, which the spec allows for signed-out APIs (§7). The description passes the kit's `openapi.loads` and `openapi.version` checks, and lints clean in Redocly apart from the `license` field.

**Checks.** These are the kit validator's discovery checks for 1.0, with the same IDs:
- `discovery.schema`
- `protocol-version`
- `domain-matches-host` (per host)
- `interface-present`
- `extension-names`
- `sign-in-disabled`
- `web-disabled`
- `web-unscoped`

Two app checks are added: size, and logo (recommended by 1.1). There are also checks for the other two files:
- `tasks.json`: every task is named, every alternative has instructions or a link, and links use https.
- `openapi.json`: the kit's `openapi.loads` and `openapi.version`, plus unique operation IDs and an https server.

Preview and Publish are disabled while a MUST check fails.

**Save → Preview → Publish.**
1. The exact bytes of each file are saved to Experience Workspace (`admin.da.live/source/{org}/{site}{path}`) as raw `application/json`.
2. They are previewed and published with `api.aem.live/{org}/sites/{site}/{preview|live}{path}`.
3. `tasks.json` and `openapi.json` go first, so `poppy.json` never points at a missing file.
4. A file that is no longer needed is unpublished and deleted after `poppy.json` is published.

**Remove.** Unpublishes all three files, unpreviews them, and deletes the drafts.

**Optional header rule.** Adds `access-control-allow-origin: *` for `/.well-known/**` only, so the app can read the served file back. This needs site admin rights. Agents fetch the file server-side and don't need it.

## Things to know

- **Use the app's buttons, not DA's Preview and Publish buttons.** On sites without the Helix 6 upgrade, DA's buttons call `admin.hlx.page`. That service rejects a non-sheet JSON file with `400 invalid sheet; unknown type`. `api.aem.live` accepts it (helix-api-service #540).
- **Domain must match the serving host.** Agents only trust the file on the host it names. `www.example.com` and `example.com` are different companies. Use the production host. On the `aem.live` origin the app shows the expected mismatch as fine.
- **Gateway endpoints need consent.** The Gateway records agents' requests for Personal Agent Intent Insights. Your organization must have given Poppy consent in AEM Experience Hub, and the app asks you to confirm that first.
  - The Gateway answers for any host, so the app can't detect consent itself.
  - The app never calls the agent or MCP endpoints.
- **Token handling.** The app uses your Experience Workspace sign-in through the SDK, and only on Adobe origins. Customer hosts are fetched without credentials.
- **No query strings on the file.** Asking EDS for `poppy.json?limit=…` returns an error. Agents don't add query strings.
- **One protocol version.** The app writes `protocol_version: "1.0"`, the published version. The 1.1 draft is not supported yet.

## Demo

`somarc/da-oak` is set up as the demo site:
- two excluded tasks;
- a `/locations` sheet described as `getLocations`;
- the `/.well-known/**` header rule, so every row under "Hosts" is checked.

Open `https://da.live/app/somarc/ew-poppy/tools/poppy#/somarc/da-oak` at a wide window (three columns from 1300 px). Then try an agent's call:

```bash
curl -H 'Poppy-Version: 1.0' 'https://main--da-oak--somarc.aem.live/locations.json?limit=2'
```

## Develop

```bash
npm test                 # node --test: the three files, parsers, checks, header merge
npm run lint             # syntax check
aem up --no-open         # serves tools/poppy.html on http://localhost:3000
```

Then open `https://da.live/app/somarc/ew-poppy/tools/poppy?ref=local#/{org}/{site}`. Any branch works the same way with `?ref={branch}`.

| File | Role |
|---|---|
| `tools/poppy.html` | App page (loads the Experience Workspace SDK) |
| `tools/poppy/poppy.js` | UI and the save, preview and publish flow |
| `tools/poppy/doc.js` | Builds and parses `poppy.json`, `tasks.json` and `openapi.json` (pure) |
| `tools/poppy/checks.js` | Discovery, tasks and OpenAPI checks (pure) |
| `tools/poppy/api.js` | Experience Workspace, `api.aem.live` and site config calls; customer-host fetch |

## Credits

The checks are ported from the Personal Agent Protocol kit (`kit/company/validate/checks/discovery.ts`, `kit/company/schemas/poppy.schema.json`), Apache-2.0: https://github.com/personal-agent-protocol/personal-agent-protocol
