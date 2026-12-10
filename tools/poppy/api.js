/**
 * Network calls for the Poppy app. Every Adobe API call goes through the SDK's
 * daFetch (it adds the user's current IMS token). Customer hosts are fetched with
 * plain fetch and no credentials, so the token never leaves Adobe origins.
 */

const DA_ADMIN = 'https://admin.da.live';
const AEM_API = 'https://api.aem.live';
const HLX_ADMIN = 'https://admin.hlx.page';

/** The headers rule that lets this app (and other tools) read the published files. */
export const WELL_KNOWN_HEADERS_KEY = '/.well-known/**';
export const WELL_KNOWN_CORS = { key: 'access-control-allow-origin', value: '*' };

async function readError(resp) {
  const xError = resp.headers.get('x-error');
  if (xError) return xError;
  try {
    const text = await resp.text();
    return text.slice(0, 300) || `${resp.status} ${resp.statusText}`;
  } catch {
    return `${resp.status} ${resp.statusText}`;
  }
}

export function createApi(daFetch) {
  const call = (url, opts) => daFetch(url, opts);

  return {
    /**
     * A file in Experience Workspace (DA source). Returns { status, text, lastModified, permissions }.
     * lastModified equals the status API's sourceLastModified once previewed/published.
     */
    async getSource(org, site, path) {
      const resp = await call(`${DA_ADMIN}/source/${org}/${site}${path}`);
      // daFetch exposes x-da-actions as resp.permissions, e.g. ['read', 'write'].
      const { permissions } = resp;
      if (resp.status === 404) return { status: 404, text: null, permissions };
      if (!resp.ok) return { status: resp.status, error: await readError(resp) };
      return {
        status: resp.status,
        text: await resp.text(),
        lastModified: resp.headers.get('last-modified'),
        permissions,
      };
    },

    /** Saves the exact bytes as raw application/json (DA stores them unchanged). */
    async putSource(org, site, path, text) {
      const resp = await call(`${DA_ADMIN}/source/${org}/${site}${path}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: text,
      });
      return { ok: resp.ok, status: resp.status, error: resp.ok ? null : await readError(resp) };
    },

    async deleteSource(org, site, path) {
      const resp = await call(`${DA_ADMIN}/source/${org}/${site}${path}`, { method: 'DELETE' });
      return { ok: resp.ok || resp.status === 404, status: resp.status, error: resp.ok ? null : await readError(resp) };
    },

    /** Names of the sheets (.json) in a DA folder, as site paths ('/stores'). */
    async listSheets(org, site, folder = '/') {
      const resp = await call(`${DA_ADMIN}/list/${org}/${site}${folder}`);
      if (!resp.ok) return [];
      const items = await resp.json();
      return (Array.isArray(items) ? items : [])
        .filter((i) => i.ext === 'json')
        .map((i) => `${folder}${i.name}`.replace(/\/+/g, '/'));
    },

    /**
     * Preview and live state of a path. api.aem.live is used (not admin.hlx.page) because only it
     * accepts a raw JSON document from DA; admin.hlx.page rejects it as "invalid sheet".
     */
    async getStatus(org, site, path) {
      const resp = await call(`${AEM_API}/${org}/sites/${site}/status${path}`);
      if (!resp.ok) return { ok: false, status: resp.status, error: await readError(resp) };
      return { ok: true, status: resp.status, data: await resp.json() };
    },

    /** env: 'preview' | 'live'. method: POST to update, DELETE to remove. */
    async aem(org, site, path, env, method = 'POST') {
      const resp = await call(`${AEM_API}/${org}/sites/${site}/${env}${path}`, { method });
      return { ok: resp.ok || (method === 'DELETE' && resp.status === 404), status: resp.status, error: resp.ok ? null : await readError(resp) };
    },

    /** Site config, for the production host. Readable by most site users. */
    async getSiteConfig(org, site) {
      let resp = await call(`${AEM_API}/${org}/sites/${site}/config.json`);
      if (!resp.ok) resp = await call(`${HLX_ADMIN}/config/${org}/sites/${site}.json`);
      if (!resp.ok) return { ok: false, status: resp.status, error: await readError(resp) };
      return { ok: true, data: await resp.json() };
    },

    /** Custom response headers of the site (admin.hlx.page; config read needed). */
    async getHeaders(org, site) {
      const resp = await call(`${HLX_ADMIN}/config/${org}/sites/${site}/headers.json`);
      if (resp.status === 404) return { ok: true, data: {} };
      if (!resp.ok) return { ok: false, status: resp.status, error: await readError(resp) };
      return { ok: true, data: await resp.json() };
    },

    /** Writes the whole headers object (the API replaces it, so callers merge first). */
    async setHeaders(org, site, headers) {
      const resp = await call(`${HLX_ADMIN}/config/${org}/sites/${site}/headers.json`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(headers),
      });
      return { ok: resp.ok, status: resp.status, error: resp.ok ? null : await readError(resp) };
    },
  };
}

/** Adds the /.well-known/** CORS rule to a headers object without touching other rules. */
export function withWellKnownCors(headers) {
  const next = structuredClone(headers || {});
  const rules = Array.isArray(next[WELL_KNOWN_HEADERS_KEY]) ? next[WELL_KNOWN_HEADERS_KEY] : [];
  const has = rules.some((r) => r?.key?.toLowerCase() === WELL_KNOWN_CORS.key);
  if (!has) rules.push({ ...WELL_KNOWN_CORS });
  next[WELL_KNOWN_HEADERS_KEY] = rules;
  return next;
}

/** True when the headers already let browsers read /.well-known/ files. */
export function hasWellKnownCors(headers) {
  return Object.entries(headers || {}).some(([pattern, rules]) => {
    const matches = pattern === WELL_KNOWN_HEADERS_KEY || pattern === '/**';
    return matches && Array.isArray(rules)
      && rules.some((r) => r?.key?.toLowerCase() === WELL_KNOWN_CORS.key);
  });
}

/**
 * Reads what a host serves, as an agent would. Plain fetch, no credentials, no query
 * string (EDS answers ?limit/?offset/?sheet on raw JSON with an error).
 * Returns { blocked: true } when the browser may not read the response (no CORS header).
 */
export async function fetchServed(host, path) {
  const url = `https://${host}${path}`;
  try {
    const resp = await fetch(url, { cache: 'no-store', credentials: 'omit', redirect: 'follow' });
    const finalHost = new URL(resp.url || url).host;
    return {
      url,
      status: resp.status,
      contentType: resp.headers.get('content-type') || '',
      finalHost,
      text: resp.ok ? await resp.text() : null,
    };
  } catch {
    return { url, blocked: true };
  }
}
