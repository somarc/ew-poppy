# Poppy for Edge Delivery Services

An Experience Workspace app that publishes `/.well-known/poppy.json` for an EDS site.
The file is the discovery document of Poppy, the Personal Agent Protocol by Meta and Sierra, version 1.0.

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

**Discovery file.** The form writes a valid document:
- organization name, domain and logo;
- whether agents may browse the site;
- optionally, the endpoints of Adobe's Personal Agent Gateway (site guide, read-only search, tasks).

If you need fields the form doesn't manage, edit the file as JSON. A file the form can't represent opens as JSON, so nothing is dropped.

**Checks.** These are the kit validator's discovery checks for 1.0, with the same IDs:
- `discovery.schema`
- `protocol-version`
- `domain-matches-host` (per host)
- `interface-present`
- `extension-names`
- `sign-in-disabled`
- `web-disabled`
- `web-unscoped`

Two app checks are added: size, and logo (recommended by 1.1). Preview and Publish are disabled while a MUST check fails.

**Save → Preview → Publish.**
1. The exact bytes are saved to Experience Workspace (`admin.da.live/source/{org}/{site}/.well-known/poppy.json`) as raw `application/json`.
2. They are previewed and published with `api.aem.live/{org}/sites/{site}/{preview|live}/.well-known/poppy.json`.

**Remove.** Unpublishes the file, unpreviews it, and deletes the draft.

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

## Develop

```bash
npm test                 # node --test: document building, parsing, checks, header merge
npm run lint             # syntax check
aem up --no-open         # serves tools/poppy.html on http://localhost:3000
```

Then open `https://da.live/app/somarc/ew-poppy/tools/poppy?ref=local#/{org}/{site}`. Any branch works the same way with `?ref={branch}`.

| File | Role |
|---|---|
| `tools/poppy.html` | App page (loads the Experience Workspace SDK) |
| `tools/poppy/poppy.js` | UI and the save, preview and publish flow |
| `tools/poppy/doc.js` | Builds and parses the document (pure) |
| `tools/poppy/checks.js` | Discovery checks (pure) |
| `tools/poppy/api.js` | Experience Workspace, `api.aem.live` and site config calls; customer-host fetch |

## Credits

The checks are ported from the Personal Agent Protocol kit (`kit/company/validate/checks/discovery.ts`, `kit/company/schemas/poppy.schema.json`), Apache-2.0: https://github.com/personal-agent-protocol/personal-agent-protocol
