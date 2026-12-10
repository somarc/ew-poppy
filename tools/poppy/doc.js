/**
 * Builds and reads the files this app publishes for an EDS site:
 *   /.well-known/poppy.json          discovery document (Personal Agent Protocol 1.0)
 *   /.well-known/poppy/tasks.json    tasks response: excluded tasks + feedback (spec section 9)
 *   /.well-known/poppy/openapi.json  OpenAPI 3.1 description of the site's own public JSON
 * Pure functions only: no DOM, no network. Tested in test/doc.test.js.
 */

export const PROTOCOL_VERSION = '1.0';
export const WELL_KNOWN_PATH = '/.well-known/poppy.json';
export const TASKS_PATH = '/.well-known/poppy/tasks.json';
export const OPENAPI_PATH = '/.well-known/poppy/openapi.json';
export const INDEX_PATH = '/query-index.json';
export const GATEWAY_ORIGIN = 'https://personal-agent-gateway.adobe.io';

/** The files, in the order they are published (dependencies before poppy.json). */
export const FILES = [
  { key: 'tasks', path: TASKS_PATH, label: 'tasks.json' },
  { key: 'openapi', path: OPENAPI_PATH, label: 'openapi.json' },
  { key: 'poppy', path: WELL_KNOWN_PATH, label: 'poppy.json' },
];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const onlyKeys = (obj, allowed) => Object.keys(obj).every((k) => allowed.includes(k));
const trim = (v) => (typeof v === 'string' ? v.trim() : '');

/**
 * Base URL of Adobe's Personal Agent Gateway for one host of an EDS site.
 * Pattern observed on live EDS sites, e.g. attribution.now:
 * https://personal-agent-gateway.adobe.io/h/{host}/s/eds-{org}--{site}/poppy
 */
export function gatewayBase({ host, org, site }) {
  return `${GATEWAY_ORIGIN}/h/${host}/s/eds-${org}--${site}/poppy`;
}

export const ownUrl = (domain, path) => `https://${domain}${path}`;

/** Editable default descriptions. The Gateway ones match what the Gateway itself publishes. */
export function defaultDescriptions(name, host, { index = true } = {}) {
  const who = name || host;
  return {
    agent: `${who}'s guide for personal agents: tell it what the user wants to do or know on ${host} and it answers with where to go on the site. It can't sign in, buy, book or submit forms.`,
    mcp: `${who}'s website for personal agents, as a read-only MCP server: ask search_site what the user wants to do or know on ${host} and it answers with where to go on the site. It can't sign in, buy, book or submit forms.`,
    siteData: `Read-only data that ${host} publishes as JSON: ${index ? 'its list of pages and its data sheets' : 'its data sheets'}. No sign-in; every visitor gets the same response.`,
  };
}

/* ---------- site data (OpenAPI) ---------- */

/** '/stores', 'stores', '/Data/Stores.json' -> '/data/stores.json'. '' when not a usable sheet path. */
export function sheetPath(input) {
  let p = trim(input).toLowerCase();
  if (!p) return '';
  if (!p.startsWith('/')) p = `/${p}`;
  if (!p.endsWith('.json')) p = `${p}.json`;
  const ok = /^(\/[a-z0-9][a-z0-9_-]*)+\.json$/.test(p);
  if (!ok || p.startsWith('/.well-known') || p === INDEX_PATH) return '';
  return p;
}

/** '/query-index.json' -> 'listPages'; '/data/store-list.json' -> 'getDataStoreList'. */
export function operationId(path) {
  if (path === INDEX_PATH) return 'listPages';
  const words = path.replace(/\.json$/, '').split(/[/_-]+/).filter(Boolean);
  return `get${words.map((w) => w[0].toUpperCase() + w.slice(1)).join('')}`;
}

/** Column names of a DA sheet (single sheet) as stored in DA source. [] when unknown. */
export function sheetColumns(daSheet) {
  if (!isObj(daSheet)) return [];
  const rows = Array.isArray(daSheet.data) ? daSheet.data : null;
  if (!rows || rows.length === 0) return [];
  return Object.keys(rows[0]).filter((k) => !k.startsWith(':'));
}

const LIMIT_OFFSET = [{ $ref: '#/components/parameters/limit' }, { $ref: '#/components/parameters/offset' }];
const NOT_FOUND = { $ref: '#/components/responses/NotFound' };

function sheetResponse(itemSchema, description) {
  return {
    description,
    content: {
      'application/json': {
        schema: {
          type: 'object',
          required: ['total', 'offset', 'limit', 'data'],
          properties: {
            total: { type: 'integer', description: 'Number of rows in the sheet.' },
            offset: { type: 'integer' },
            limit: { type: 'integer' },
            data: { type: 'array', items: itemSchema },
            columns: { type: 'array', items: { type: 'string' } },
          },
        },
      },
    },
  };
}

/**
 * OpenAPI 3.1 description of the site's public JSON, or null when there is nothing to describe.
 * @param {object} state form state; uses name, domain, siteData { enabled, index, sheets }
 */
export function buildOpenApi(state) {
  const sd = state.siteData || {};
  const sheets = (sd.sheets || [])
    .map((s) => ({ ...s, path: sheetPath(s.path) }))
    .filter((s) => s.path);
  if (!sd.enabled || (!sd.index && sheets.length === 0)) return null;
  const domain = trim(state.domain).toLowerCase();
  const name = trim(state.name) || domain;

  const paths = {};
  if (sd.index) {
    paths[INDEX_PATH] = {
      get: {
        operationId: operationId(INDEX_PATH),
        summary: 'List the published pages',
        description: 'Every published page of the site with its title, description and image, from the site index. Use limit and offset to page through.',
        parameters: LIMIT_OFFSET,
        responses: { 200: sheetResponse({ $ref: '#/components/schemas/Page' }, 'The pages of the site.'), 404: NOT_FOUND },
      },
    };
  }
  sheets.forEach((s) => {
    const columns = Array.isArray(s.columns) ? s.columns : [];
    const item = columns.length
      ? { type: 'object', properties: Object.fromEntries(columns.map((c) => [c, { type: 'string' }])) }
      : { type: 'object', additionalProperties: { type: 'string' } };
    const summary = trim(s.description) || `Read ${s.path}`;
    paths[s.path] = {
      get: {
        operationId: operationId(s.path),
        summary,
        parameters: LIMIT_OFFSET,
        responses: { 200: sheetResponse(item, 'The rows of the sheet.'), 404: NOT_FOUND },
      },
    };
  });

  return {
    openapi: '3.1.0',
    info: {
      title: `${name} site data`,
      version: '1.0.0',
      description: 'Read-only JSON that this Edge Delivery Services site publishes. No sign-in, and the same response for every visitor, so the Poppy-Session header is accepted and not needed. Lists are sheets: page through them with limit and offset.',
    },
    servers: [{ url: `https://${domain}` }],
    // Public, signed-out data: no authentication on any operation.
    security: [],
    paths,
    components: {
      responses: {
        NotFound: {
          description: 'The sheet or index is not published.',
          content: { 'text/plain': { schema: { type: 'string' } } },
        },
      },
      parameters: {
        limit: {
          name: 'limit', in: 'query', required: false, description: 'How many rows to return.', schema: { type: 'integer', minimum: 1 },
        },
        offset: {
          name: 'offset', in: 'query', required: false, description: 'How many rows to skip.', schema: { type: 'integer', minimum: 0 },
        },
      },
      schemas: {
        Page: {
          type: 'object',
          required: ['path'],
          properties: {
            path: { type: 'string', description: 'The page path on this host, such as /about.' },
            title: { type: 'string' },
            description: { type: 'string' },
            image: { type: 'string', description: 'Image URL, absolute or relative to this host.' },
            lastModified: { type: 'integer', description: 'Last change, in seconds since 1970.' },
          },
          additionalProperties: { type: 'string' },
        },
      },
    },
    'x-ew-poppy': {
      sheets: sheets.map((s) => ({ path: s.path, description: trim(s.description), columns: s.columns || [] })),
    },
  };
}

/** openapi.json written by this app -> { sheets, index } or { reason }. */
export function parseOpenApi(doc) {
  if (!isObj(doc) || !isObj(doc.paths)) return { reason: 'openapi.json is not an OpenAPI description this app wrote.' };
  const meta = doc['x-ew-poppy'];
  if (!isObj(meta) || !Array.isArray(meta.sheets)) {
    return { reason: 'openapi.json was not written by this app, so it is left as is.' };
  }
  return {
    index: INDEX_PATH in doc.paths,
    sheets: meta.sheets.map((s) => ({
      path: s.path || '', description: s.description || '', columns: Array.isArray(s.columns) ? s.columns : [],
    })),
  };
}

/* ---------- tasks ---------- */

/**
 * Tasks response, or null when there is nothing to list.
 * @param {object} state uses tasks [{ task, instructions, url }], gateway, domain, org, site
 */
export function buildTasks(state) {
  const excluded = (state.tasks || [])
    .map((t) => ({ task: trim(t.task), instructions: trim(t.instructions), url: trim(t.url) }))
    .filter((t) => t.task)
    .map(({ task, instructions, url }) => {
      const entry = { task };
      if (instructions || url) {
        entry.alternative = {};
        if (instructions) entry.alternative.instructions = instructions;
        if (url) entry.alternative.references = [{ type: 'web', url }];
      }
      return entry;
    });
  if (excluded.length === 0) return null;
  const doc = { excluded_tasks: excluded };
  if (state.gateway) {
    const domain = trim(state.domain).toLowerCase();
    doc.feedback = { endpoint: `${gatewayBase({ host: domain, org: state.org, site: state.site })}/feedback` };
  }
  return doc;
}

/** tasks.json -> { tasks } or { reason } when it holds more than this editor manages. */
export function parseTasks(doc) {
  if (!isObj(doc) || !onlyKeys(doc, ['excluded_tasks', 'feedback'])) {
    return { reason: 'tasks.json has content this editor does not manage (for example skills), so it is left as is.' };
  }
  const list = doc.excluded_tasks || [];
  if (!Array.isArray(list)) return { reason: 'excluded_tasks is not a list.' };
  const tasks = [];
  for (let i = 0; i < list.length; i += 1) {
    const e = list[i];
    const alt = e?.alternative;
    const refs = alt?.references || [];
    const simple = isObj(e) && onlyKeys(e, ['task', 'alternative'])
      && (alt === undefined || (isObj(alt) && onlyKeys(alt, ['instructions', 'references'])))
      && Array.isArray(refs) && refs.length <= 1 && refs.every((r) => r?.type === 'web' && onlyKeys(r, ['type', 'url']));
    if (!simple) return { reason: 'tasks.json has alternatives this editor does not manage (API or MCP references), so it is left as is.' };
    tasks.push({ task: e.task || '', instructions: alt?.instructions || '', url: refs[0]?.url || '' });
  }
  return { tasks };
}

/* ---------- poppy.json ---------- */

/**
 * Form state -> poppy.json object. Key order follows the spec's examples.
 * state: name, domain, logoUri, browse, gateway, agentDescription, mcpDescription, org, site,
 *        tasks [...], siteData { enabled, description, index, sheets }
 */
export function buildDoc(state) {
  const domain = trim(state.domain).toLowerCase();
  const name = trim(state.name);
  const doc = {
    protocol_version: PROTOCOL_VERSION,
    organization: { name, domain },
  };
  const logo = trim(state.logoUri);
  if (logo) doc.organization.logo_uri = logo;

  const defaults = defaultDescriptions(name, domain, { index: !!state.siteData?.index });
  const base = state.gateway ? gatewayBase({ host: domain, org: state.org, site: state.site }) : '';

  if (state.gateway) {
    doc.agent = {
      protocols: [{
        type: 'poppy',
        endpoint: `${base}/agent`,
        description: trim(state.agentDescription) || defaults.agent,
      }],
    };
  }
  doc.web = state.browse ? {} : { disabled: true };

  const apis = [];
  if (state.gateway) {
    apis.push({ type: 'mcp', url: `${base}/mcp`, description: trim(state.mcpDescription) || defaults.mcp });
  }
  // keepOpenApiFile / keepTasksFile: the file exists but its editor can't represent it, so it is
  // left untouched and poppy.json keeps pointing to it.
  if (buildOpenApi(state) || state.keepOpenApiFile) {
    apis.push({
      type: 'openapi',
      url: ownUrl(domain, OPENAPI_PATH),
      description: trim(state.siteData?.description) || defaults.siteData,
    });
  }
  if (apis.length) doc.apis = apis;

  if (buildTasks(state) || state.keepTasksFile) doc.tasks = { endpoint: ownUrl(domain, TASKS_PATH) };
  else if (state.gateway) doc.tasks = { endpoint: `${base}/tasks.json` };
  return doc;
}

/** All three files as objects (null when a file is not needed). */
export function buildFiles(state) {
  return { poppy: buildDoc(state), tasks: buildTasks(state), openapi: buildOpenApi(state) };
}

/** Serializes exactly as published: 2-space JSON plus a trailing newline. */
export function serialize(doc) {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

/**
 * poppy.json object -> form state (identity, interfaces), when the document has only what the
 * form manages. Returns { state } or { reason }; tasks and site data come from their own files.
 */
export function parseDoc(doc) {
  if (!isObj(doc)) return { reason: 'The file is not a JSON object.' };
  if (!onlyKeys(doc, ['protocol_version', 'organization', 'agent', 'web', 'apis', 'tasks'])) {
    return { reason: 'The file has fields the form does not manage (for example auth, extensions or supported_versions).' };
  }
  const org = doc.organization;
  if (!isObj(org) || !onlyKeys(org, ['name', 'domain', 'logo_uri'])) {
    return { reason: 'organization has fields the form does not manage.' };
  }
  const { web } = doc;
  if (!isObj(web) || !onlyKeys(web, ['disabled']) || (web.disabled !== undefined && web.disabled !== true)) {
    return { reason: 'web has settings the form does not manage (for example a browser session endpoint).' };
  }
  const domain = (org.domain || '').toLowerCase();
  const isGateway = (url, suffix) => typeof url === 'string' && url.startsWith(`${GATEWAY_ORIGIN}/h/`) && url.endsWith(suffix);
  const isOwn = (url, path) => url === ownUrl(domain, path);

  const proto = doc.agent?.protocols;
  if (doc.agent !== undefined) {
    const ok = isObj(doc.agent) && onlyKeys(doc.agent, ['protocols']) && Array.isArray(proto)
      && proto.length === 1 && proto[0].type === 'poppy' && isGateway(proto[0].endpoint, '/agent');
    if (!ok) return { reason: 'The file lists an agent other than Adobe\'s Personal Agent Gateway.' };
  }
  const apis = doc.apis === undefined ? [] : doc.apis;
  if (!Array.isArray(apis)) return { reason: 'apis is not a list.' };
  const mcp = apis.filter((a) => a?.type === 'mcp' && isGateway(a.url, '/mcp'));
  const oas = apis.filter((a) => a?.type === 'openapi' && isOwn(a.url, OPENAPI_PATH));
  if (mcp.length + oas.length !== apis.length || mcp.length > 1 || oas.length > 1) {
    return { reason: 'The file lists APIs this app did not add.' };
  }
  const gateway = doc.agent !== undefined;
  if (gateway !== (mcp.length === 1)) {
    return { reason: 'The Gateway agent and its MCP server should be listed together.' };
  }
  const tasksUrl = doc.tasks?.endpoint;
  if (doc.tasks !== undefined && !(isObj(doc.tasks) && onlyKeys(doc.tasks, ['endpoint'])
    && (isOwn(tasksUrl, TASKS_PATH) || (gateway && isGateway(tasksUrl, '/tasks.json'))))) {
    return { reason: 'tasks points somewhere this app does not manage.' };
  }

  return {
    state: {
      name: org.name || '',
      domain: org.domain || '',
      logoUri: org.logo_uri || '',
      browse: web.disabled !== true,
      gateway,
      agentDescription: gateway ? proto[0].description || '' : '',
      mcpDescription: mcp[0]?.description || '',
      siteData: { enabled: oas.length === 1, description: oas[0]?.description || '' },
      tasksOwn: isOwn(tasksUrl, TASKS_PATH),
    },
  };
}

/**
 * Hosts that will serve the files for an EDS site, from its site config.
 * The production host is the one agents use; the aem.live host is Adobe's origin.
 */
export function hostsFor(config, org, site) {
  const hosts = [];
  const prod = config?.cdn?.prod?.host;
  if (prod) hosts.push({ host: prod.toLowerCase(), role: 'production' });
  hosts.push({ host: `main--${site}--${org}.aem.live`, role: 'origin' });
  return hosts;
}
