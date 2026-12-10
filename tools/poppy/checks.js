/**
 * Checks a poppy.json document the way personal agents and the Poppy kit validator do.
 * Ported from personal-agent-protocol kit/company/validate/checks/discovery.ts and
 * kit/company/schemas/poppy.schema.json (Apache-2.0), protocol version 1.0.
 * Check IDs match the kit's so results can be compared with `validate check`.
 * Pure functions only: no DOM, no network. Tested in test/checks.test.js.
 */

import { PROTOCOL_VERSION } from './doc.js';

export const MUST = 'must';
export const SHOULD = 'should';

const HTTPS_URL = /^https:\/\/[^\s/?#]+/;
const DOMAIN = /^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+(:[1-9][0-9]{0,4})?$/;
const VERSION = /^[0-9]+\.[0-9]+$/;
const SCOPE = /^[\x21\x23-\x5B\x5D-\x7E]+$/;
const EXTENSION_DOMAIN_NAME = /^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+\/\S+$/;
const PROTOCOL_EXTENSIONS = ['browser-control', 'disclosures', 'links', 'mediated-sign-in', 'operations', 'ucp'];
const RESERVED_FIELD_NAMES = ['grant_type', 'scope', 'client_id', 'client_secret', 'client_assertion',
  'client_assertion_type', 'resource', 'sign_in_id', 'one_time_code'];

// Clients are advised to cap the document at about 100 KB (guides, Discovery).
export const MAX_BYTES = 100 * 1024;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string';
const nonEmpty = (v) => isStr(v) && v.length > 0;

/** Schema rules from poppy.schema.json. Returns a list of "path: problem" strings. */
export function schemaErrors(doc) {
  const errors = [];
  const err = (path, msg) => errors.push(`${path || '(root)'}: ${msg}`);
  const url = (v, path) => {
    if (!isStr(v) || !HTTPS_URL.test(v)) err(path, 'must be an https:// URL');
  };

  if (!isObj(doc)) {
    err('', 'must be a JSON object');
    return errors;
  }
  if (!isStr(doc.protocol_version)) err('protocol_version', 'is required, a string "major.minor"');
  else if (!VERSION.test(doc.protocol_version)) err('protocol_version', 'must look like "1.0"');

  if (doc.supported_versions !== undefined) {
    if (!isObj(doc.supported_versions)) err('supported_versions', 'must be an object');
    else {
      Object.entries(doc.supported_versions).forEach(([k, v]) => {
        if (!VERSION.test(k)) err(`supported_versions.${k}`, 'key must look like "1.0"');
        url(v, `supported_versions.${k}`);
      });
    }
  }

  const org = doc.organization;
  if (!isObj(org)) err('organization', 'is required, an object with name and domain');
  else {
    if (!nonEmpty(org.name)) err('organization.name', 'is required and must not be empty');
    if (!isStr(org.domain)) err('organization.domain', 'is required');
    else if (!DOMAIN.test(org.domain)) err('organization.domain', 'must be a host name such as www.example.com (no scheme or path)');
    if (org.logo_uri !== undefined) url(org.logo_uri, 'organization.logo_uri');
  }

  if (doc.auth !== undefined) {
    const { auth } = doc;
    if (!isObj(auth)) err('auth', 'must be an object');
    else {
      if (auth.issuer !== undefined) url(auth.issuer, 'auth.issuer');
      if (auth.disabled !== undefined && typeof auth.disabled !== 'boolean') err('auth.disabled', 'must be true or false');
      if (auth.scopes !== undefined) {
        if (!isObj(auth.scopes)) err('auth.scopes', 'must be an object');
        else Object.entries(auth.scopes).forEach(([k, v]) => { if (!nonEmpty(v)) err(`auth.scopes.${k}`, 'must be a non-empty string'); });
      }
      if (auth.scope_hints !== undefined) {
        if (!isObj(auth.scope_hints)) err('auth.scope_hints', 'must be an object');
        else {
          Object.entries(auth.scope_hints).forEach(([k, v]) => {
            if (!isObj(v)) { err(`auth.scope_hints.${k}`, 'must be an object'); return; }
            if (!['none', 'reversible', 'irreversible'].includes(v.changes)) err(`auth.scope_hints.${k}.changes`, 'must be none, reversible or irreversible');
            if (typeof v.personal_data !== 'boolean') err(`auth.scope_hints.${k}.personal_data`, 'must be true or false');
          });
        }
      }
    }
  }

  if (doc.agent !== undefined) {
    const p = doc.agent?.protocols;
    if (!isObj(doc.agent)) err('agent', 'must be an object');
    else if (!Array.isArray(p) || p.length === 0) err('agent.protocols', 'is required, a non-empty list');
    else {
      p.forEach((e, i) => {
        const at = `agent.protocols[${i}]`;
        if (!isObj(e)) { err(at, 'must be an object'); return; }
        if (!nonEmpty(e.type)) err(`${at}.type`, 'is required');
        url(e.endpoint, `${at}.endpoint`);
        if (!nonEmpty(e.description)) err(`${at}.description`, 'is required and must not be empty');
        if (e.access !== undefined && !isStr(e.access)) err(`${at}.access`, 'must be a string');
      });
    }
  }

  if (doc.tasks !== undefined) {
    if (!isObj(doc.tasks)) err('tasks', 'must be an object');
    else url(doc.tasks.endpoint, 'tasks.endpoint');
  }

  if (doc.web !== undefined) {
    const { web } = doc;
    if (!isObj(web)) err('web', 'must be an object');
    else {
      if (web.browser_session_endpoint !== undefined) url(web.browser_session_endpoint, 'web.browser_session_endpoint');
      ['disabled', 'unscoped'].forEach((k) => {
        if (web[k] !== undefined && typeof web[k] !== 'boolean') err(`web.${k}`, 'must be true or false');
      });
    }
  }

  if (doc.apis !== undefined) {
    if (!Array.isArray(doc.apis)) err('apis', 'must be a list');
    else {
      doc.apis.forEach((a, i) => {
        const at = `apis[${i}]`;
        if (!isObj(a)) { err(at, 'must be an object'); return; }
        if (!nonEmpty(a.type)) err(`${at}.type`, 'is required');
        url(a.url, `${at}.url`);
        if (!nonEmpty(a.description)) err(`${at}.description`, 'is required and must not be empty');
      });
    }
  }

  if (doc.extensions !== undefined) {
    if (!isObj(doc.extensions)) err('extensions', 'must be an object');
    else {
      Object.entries(doc.extensions).forEach(([name, entries]) => {
        const at = `extensions.${name}`;
        if (!Array.isArray(entries) || entries.length === 0) { err(at, 'must be a non-empty list'); return; }
        entries.forEach((e, i) => {
          if (!isObj(e) || !nonEmpty(e.version)) { err(`${at}[${i}].version`, 'is required'); return; }
          if (name !== 'mediated-sign-in' && e.endpoint !== undefined) url(e.endpoint, `${at}[${i}].endpoint`);
          if (name === 'mediated-sign-in' && e.version === '1') {
            if (!Array.isArray(e.fields) || e.fields.length === 0) err(`${at}[${i}].fields`, 'is required, a non-empty list');
            else {
              e.fields.forEach((f, j) => {
                if (!isObj(f) || !nonEmpty(f.name) || !nonEmpty(f.label) || typeof f.secret !== 'boolean') {
                  err(`${at}[${i}].fields[${j}]`, 'needs name, label and secret');
                } else if (RESERVED_FIELD_NAMES.includes(f.name)) {
                  err(`${at}[${i}].fields[${j}].name`, `"${f.name}" is reserved`);
                }
              });
            }
            if (!Array.isArray(e.scopes) || e.scopes.length === 0 || !e.scopes.every((s) => isStr(s) && SCOPE.test(s))) {
              err(`${at}[${i}].scopes`, 'is required, a non-empty list of scope names');
            }
          }
        });
      });
    }
  }
  return errors;
}

function needsIssuer(doc) {
  return [
    doc.auth?.issuer !== undefined ? 'auth.issuer' : '',
    doc.agent?.protocols?.some?.((p) => p?.type === 'poppy' && p?.access === 'signed_in') ? 'signed_in access' : '',
    doc.extensions?.['mediated-sign-in'] !== undefined ? 'Mediated Sign-In' : '',
  ].filter(Boolean);
}

/**
 * Runs every check that applies to the document itself.
 * @param {string} text the exact bytes to publish (or that were served)
 * @param {object} [opts]
 * @param {string} [opts.host] the host that serves (or will serve) the file
 * @returns {{id: string, level: string, ok: boolean|null, message: string}[]}
 *   ok null means the check does not apply (skipped).
 */
export function checkText(text, { host } = {}) {
  const results = [];
  const add = (id, level, ok, message) => results.push({
    id, level, ok, message,
  });

  const bytes = new TextEncoder().encode(text).length;
  add('app.size', SHOULD, bytes <= MAX_BYTES, bytes <= MAX_BYTES
    ? `${bytes} bytes.`
    : `${bytes} bytes; clients are advised to stop reading at about 100 KB.`);

  let doc;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    add('discovery.json', MUST, false, `Not valid JSON: ${e.message}`);
    return results;
  }
  if (!isObj(doc)) {
    add('discovery.json', MUST, false, 'The file must be a JSON object.');
    return results;
  }
  add('discovery.json', MUST, true, 'A JSON object.');

  const errors = schemaErrors(doc);
  add('discovery.schema', MUST, errors.length === 0, errors.length
    ? errors.join('; ')
    : 'Every field has the form the spec defines.');

  const v = doc.protocol_version;
  add('discovery.protocol-version', MUST, v === PROTOCOL_VERSION, v === PROTOCOL_VERSION
    ? `protocol_version ${v}.`
    : `protocol_version is ${JSON.stringify(v)}; set it to "${PROTOCOL_VERSION}", the published version.`);

  const domain = doc.organization?.domain;
  if (!host) {
    add('discovery.domain-matches-host', MUST, null, 'Checked for each host under "Where it stands".');
  } else if (!isStr(domain)) {
    add('discovery.domain-matches-host', MUST, false, `organization.domain is missing; it must be "${host}".`);
  } else if (domain.toLowerCase() !== host.toLowerCase()) {
    add('discovery.domain-matches-host', MUST, false, `organization.domain "${domain}" but served by ${host}. Domains are compared ignoring case only; www and apex are different.`);
  } else {
    add('discovery.domain-matches-host', MUST, true, `organization.domain ${domain} matches the host.`);
  }

  const present = doc.agent !== undefined || doc.apis !== undefined || doc.web !== undefined;
  add('discovery.interface-present', MUST, present, present
    ? 'Lists at least one of agent, apis or web.'
    : 'List at least one interface: agent, apis or web.');

  const names = isObj(doc.extensions) ? Object.keys(doc.extensions) : [];
  if (!names.length) add('discovery.extension-names', MUST, null, 'No extensions listed.');
  else {
    const bad = names.filter((n) => !PROTOCOL_EXTENSIONS.includes(n) && !EXTENSION_DOMAIN_NAME.test(n));
    add('discovery.extension-names', MUST, bad.length === 0, bad.length
      ? `Extension names ${bad.join(', ')} must be a protocol extension or start with a domain (example.com/name).`
      : 'Extension names are valid.');
  }

  if (doc.auth?.disabled !== true) add('discovery.sign-in-disabled', MUST, true, 'Sign-in is not turned off.');
  else {
    const conflicts = needsIssuer(doc).filter((n) => n !== 'auth.issuer');
    add('discovery.sign-in-disabled', MUST, conflicts.length === 0, conflicts.length
      ? `auth.disabled is true but the file still offers ${conflicts.join(' and ')}.`
      : 'Sign-in is turned off.');
  }

  if (doc.web?.disabled !== true) add('discovery.web-disabled', MUST, true, 'Browsing is not turned off.');
  else {
    const conflicts = [
      doc.web.browser_session_endpoint !== undefined ? 'a browser_session_endpoint' : '',
      doc.agent === undefined && doc.apis === undefined ? 'no agent or apis to use instead' : '',
    ].filter(Boolean);
    add('discovery.web-disabled', MUST, conflicts.length === 0, conflicts.length
      ? `web.disabled is true with ${conflicts.join(' and ')}.`
      : 'Browsing is turned off; agents use the listed agent or APIs.');
  }

  if (doc.web?.unscoped !== true) add('discovery.web-unscoped', MUST, true, 'The website applies the Company\'s scopes.');
  else {
    const ok = doc.web.browser_session_endpoint !== undefined;
    add('discovery.web-unscoped', MUST, ok, ok
      ? 'web.unscoped with a browser session endpoint.'
      : 'web.unscoped needs web.browser_session_endpoint.');
  }

  if (doc.supported_versions !== undefined) {
    add('discovery.supported-versions', MUST, null, 'Linked version documents are not checked by this app; run the Poppy kit validator.');
  }

  const logo = doc.organization?.logo_uri;
  add('app.logo', SHOULD, !!logo, logo
    ? 'Has a logo.'
    : 'No organization.logo_uri. Optional in 1.0; the 1.1 draft recommends one so agents can show it.');

  return results;
}

/** True when no MUST-level check failed. */
export function isPublishable(results) {
  return results.every((r) => r.level !== MUST || r.ok !== false);
}
