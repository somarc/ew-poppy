/**
 * Builds and reads the /.well-known/poppy.json document this app manages.
 * Pure functions only: no DOM, no network. Tested in test/doc.test.js.
 */

export const PROTOCOL_VERSION = '1.0';
export const WELL_KNOWN_PATH = '/.well-known/poppy.json';
export const GATEWAY_ORIGIN = 'https://personal-agent-gateway.adobe.io';

/**
 * Base URL of Adobe's Personal Agent Gateway for one host of an EDS site.
 * Pattern observed on live EDS sites, e.g. attribution.now:
 * https://personal-agent-gateway.adobe.io/h/{host}/s/eds-{org}--{site}/poppy
 */
export function gatewayBase({ host, org, site }) {
  return `${GATEWAY_ORIGIN}/h/${host}/s/eds-${org}--${site}/poppy`;
}

/** The descriptions the Gateway itself publishes, as editable defaults. */
export function defaultDescriptions(name, host) {
  const who = name || host;
  return {
    agent: `${who}'s guide for personal agents: tell it what the user wants to do or know on ${host} and it answers with where to go on the site. It can't sign in, buy, book or submit forms.`,
    mcp: `${who}'s website for personal agents, as a read-only MCP server: ask search_site what the user wants to do or know on ${host} and it answers with where to go on the site. It can't sign in, buy, book or submit forms.`,
  };
}

/**
 * Form state -> poppy.json object. Key order follows the spec's examples.
 * @param {object} state
 * @param {string} state.name organization.name
 * @param {string} state.domain organization.domain (the host that serves the file)
 * @param {string} [state.logoUri] organization.logo_uri
 * @param {boolean} state.browse true: web {} (agents browse as signed-out visitors)
 * @param {boolean} state.gateway list Adobe's Personal Agent Gateway endpoints
 * @param {string} [state.agentDescription]
 * @param {string} [state.mcpDescription]
 * @param {string} state.org EDS org (for the Gateway URL)
 * @param {string} state.site EDS site (for the Gateway URL)
 */
export function buildDoc(state) {
  const domain = (state.domain || '').trim().toLowerCase();
  const name = (state.name || '').trim();
  const doc = {
    protocol_version: PROTOCOL_VERSION,
    organization: { name, domain },
  };
  const logo = (state.logoUri || '').trim();
  if (logo) doc.organization.logo_uri = logo;

  const defaults = defaultDescriptions(name, domain);
  const base = state.gateway ? gatewayBase({ host: domain, org: state.org, site: state.site }) : '';

  if (state.gateway) {
    doc.agent = {
      protocols: [{
        type: 'poppy',
        endpoint: `${base}/agent`,
        description: (state.agentDescription || '').trim() || defaults.agent,
      }],
    };
  }
  doc.web = state.browse ? {} : { disabled: true };
  if (state.gateway) {
    doc.apis = [{
      type: 'mcp',
      url: `${base}/mcp`,
      description: (state.mcpDescription || '').trim() || defaults.mcp,
    }];
    doc.tasks = { endpoint: `${base}/tasks.json` };
  }
  return doc;
}

/** Serializes exactly as published: 2-space JSON plus a trailing newline. */
export function serialize(doc) {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const onlyKeys = (obj, allowed) => Object.keys(obj).every((k) => allowed.includes(k));

/**
 * poppy.json object -> form state, when the document has only what the form manages.
 * Returns { state } or { reason } explaining why the form can't represent it
 * (the app then opens the JSON editor instead, so nothing is silently dropped).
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

  const hasAny = doc.agent !== undefined || doc.apis !== undefined || doc.tasks !== undefined;
  const state = {
    name: org.name || '',
    domain: org.domain || '',
    logoUri: org.logo_uri || '',
    browse: web.disabled !== true,
    gateway: false,
    agentDescription: '',
    mcpDescription: '',
  };
  if (!hasAny) return { state };

  const proto = doc.agent?.protocols;
  const api = doc.apis;
  const isGateway = (url) => typeof url === 'string' && url.startsWith(`${GATEWAY_ORIGIN}/h/`);
  const ok = Array.isArray(proto) && proto.length === 1 && onlyKeys(doc.agent, ['protocols'])
    && proto[0].type === 'poppy' && isGateway(proto[0].endpoint) && proto[0].endpoint.endsWith('/agent')
    && Array.isArray(api) && api.length === 1 && api[0].type === 'mcp'
    && isGateway(api[0].url) && api[0].url.endsWith('/mcp')
    && isObj(doc.tasks) && isGateway(doc.tasks.endpoint);
  if (!ok) {
    return { reason: 'The file lists agents or APIs other than Adobe\'s Personal Agent Gateway.' };
  }
  return {
    state: {
      ...state,
      gateway: true,
      agentDescription: proto[0].description || '',
      mcpDescription: api[0].description || '',
    },
  };
}

/**
 * Hosts that will serve the file for an EDS site, from its site config.
 * The production host is the one agents use; the aem.live host is Adobe's origin.
 */
export function hostsFor(config, org, site) {
  const hosts = [];
  const prod = config?.cdn?.prod?.host;
  if (prod) hosts.push({ host: prod.toLowerCase(), role: 'production' });
  hosts.push({ host: `main--${site}--${org}.aem.live`, role: 'origin' });
  return hosts;
}
