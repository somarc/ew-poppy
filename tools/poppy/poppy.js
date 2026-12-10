import DA_SDK from 'https://da.live/nx/utils/sdk.js';
import {
  buildDoc, parseDoc, serialize, defaultDescriptions, hostsFor, WELL_KNOWN_PATH,
} from './doc.js';
import { checkText, isPublishable, MUST } from './checks.js';
import {
  createApi, fetchServed, hasWellKnownCors, withWellKnownCors,
} from './api.js';

const SDK_TIMEOUT_MS = 4000;
const APP_URL = 'https://da.live/app/somarc/ew-poppy/tools/poppy';

const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  Object.entries(attrs).forEach(([k, v]) => {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v);
  });
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
};

const app = {
  api: null,
  actions: null,
  org: '',
  site: '',
  hosts: [],
  mode: 'form', // 'form' | 'json'
  savedText: null, // what the draft in DA holds
  source: null, // { status, text, lastModified }
  status: null, // api.aem.live status data
  canWrite: { source: false, preview: false, live: false },
  busy: false,
};

/* ---------- small UI helpers ---------- */

function notice(message) {
  const n = $('notice');
  n.textContent = message || '';
  n.hidden = !message;
}

function log(message, ok = true) {
  $('log').append(el('li', { class: ok ? 'ok' : 'fail', text: message }));
}

function formatDate(value) {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString();
}

function targetFromHash() {
  const m = window.location.hash.match(/^#\/([^/]+)\/([^/?#]+)/);
  return m ? { org: decodeURIComponent(m[1]), site: decodeURIComponent(m[2]) } : null;
}

/* ---------- form <-> document ---------- */

function formState() {
  const f = $('doc-form').elements;
  return {
    name: f.name.value,
    domain: f.domain.value,
    logoUri: f.logoUri.value,
    browse: f.browse.checked,
    gateway: f.gateway.checked && f.consent.checked,
    agentDescription: f.agentDescription.value,
    mcpDescription: f.mcpDescription.value,
    org: app.org,
    site: app.site,
  };
}

function fillForm(state) {
  const f = $('doc-form').elements;
  f.name.value = state.name || '';
  f.domain.value = state.domain || '';
  f.logoUri.value = state.logoUri || '';
  f.browse.checked = state.browse !== false;
  f.gateway.checked = !!state.gateway;
  f.consent.checked = !!state.gateway;
  const defaults = defaultDescriptions(state.name, state.domain);
  f.agentDescription.value = state.agentDescription || defaults.agent;
  f.mcpDescription.value = state.mcpDescription || defaults.mcp;
  syncGatewayFields();
}

function syncGatewayFields() {
  const f = $('doc-form').elements;
  document.querySelectorAll('[data-gateway]').forEach((node) => {
    node.hidden = !f.gateway.checked;
  });
}

/** The exact text that would be published. */
function currentText() {
  if (app.mode === 'json') return $('json').value;
  return serialize(buildDoc(formState()));
}

function setMode(mode, reason = '') {
  app.mode = mode;
  $('doc-form').hidden = mode === 'json';
  $('json-mode').hidden = mode !== 'json';
  $('json-reason').textContent = reason;
  $('json-reason').hidden = !reason;
  $('toggle-mode').textContent = mode === 'json' ? 'Edit with the form' : 'Edit as JSON';
}

function toggleMode() {
  if (app.mode === 'form') {
    $('json').value = currentText();
    setMode('json');
  } else {
    let doc;
    try {
      doc = JSON.parse($('json').value);
    } catch (e) {
      notice(`The JSON doesn't parse, so the form can't show it: ${e.message}`);
      return;
    }
    const parsed = parseDoc(doc);
    if (parsed.reason) {
      notice(`${parsed.reason} Keep editing it as JSON so nothing is dropped.`);
      return;
    }
    notice('');
    fillForm(parsed.state);
    setMode('form');
  }
  render();
}

/* ---------- rendering ---------- */

function renderChecks(text) {
  const list = $('checks');
  list.replaceChildren();
  const results = checkText(text);
  results.forEach((r) => {
    let mark = '–';
    let cls = 'skip';
    if (r.ok === true) { mark = '✓'; cls = 'pass'; } else if (r.ok === false) {
      mark = r.level === MUST ? '✕' : '!';
      cls = r.level === MUST ? 'fail' : 'warn';
    }
    list.append(el(
      'li',
      { class: cls },
      el('span', { class: 'mark', 'aria-hidden': 'true', text: mark }),
      el('span', { class: 'id', text: r.id }),
      el('span', { class: 'msg', text: r.message }),
    ));
  });
  return results;
}

function liveState(env) {
  const s = app.status?.[env];
  if (!s || s.status !== 200) return { label: 'Not published', cls: 'fail' };
  const current = app.source?.lastModified && s.sourceLastModified === app.source.lastModified;
  const label = `${formatDate(s.lastModified)}${current ? '' : ' (older than the draft)'}`;
  return { label, cls: current ? 'pass' : 'warn' };
}

function renderState() {
  const dl = $('state');
  dl.replaceChildren();
  const row = (term, desc, cls = '') => dl.append(el('dt', { text: term }), el('dd', { class: cls, text: desc }));

  if (!app.source) return;
  const dirty = app.savedText !== null && app.savedText !== currentText();
  let draft = 'Not saved';
  let draftCls = 'fail';
  if (app.source.status === 200) {
    draft = `Saved ${formatDate(app.source.lastModified)}${dirty ? ' · unsaved changes' : ''}`;
    draftCls = dirty ? 'warn' : 'pass';
  } else if (dirty) {
    draft = 'Not saved · unsaved changes';
  }
  row('Draft', draft, draftCls);

  if (app.status) {
    const preview = liveState('preview');
    const live = liveState('live');
    row('Preview', preview.label, preview.cls);
    row('Live', live.label, live.cls);
    if (app.status.code?.status === 200) {
      row('GitHub', 'The code repo also has this file. The published draft takes precedence.', 'warn');
    }
  } else {
    row('Preview / Live', 'Status unavailable', 'warn');
  }
}

function domainOf(text) {
  try {
    return JSON.parse(text)?.organization?.domain?.toLowerCase() || '';
  } catch {
    return '';
  }
}

async function renderHosts() {
  const list = $('hosts');
  list.replaceChildren();
  const prodHost = app.hosts.find((h) => h.role === 'production')?.host;
  let blocked = 0;
  const items = await Promise.all(app.hosts.map(async ({ host, role }) => {
    const served = await fetchServed(host);
    const li = el('li', { class: 'host' });
    const link = el('a', { href: served.url, target: '_blank', rel: 'noopener', text: host });
    li.append(link, el('span', { class: 'role', text: role === 'production' ? 'production' : 'Adobe origin' }));

    let state;
    let cls;
    if (served.blocked) {
      blocked += 1;
      state = 'Can’t read from the browser';
      cls = 'warn';
    } else if (served.status === 404) {
      state = 'Not found: agents get a 404';
      cls = 'fail';
    } else if (served.status !== 200) {
      state = `HTTP ${served.status}`;
      cls = 'fail';
    } else {
      const results = checkText(served.text, { host: served.finalHost });
      const domainCheck = results.find((r) => r.id === 'discovery.domain-matches-host');
      const usable = isPublishable(results);
      const same = served.text === app.savedText;
      // On the Adobe origin the file names the production host; that is the point.
      const namesProd = prodHost && domainOf(served.text) === prodHost;
      if (!usable && role === 'origin' && domainCheck?.ok === false && namesProd
        && isPublishable(results.filter((r) => r !== domainCheck))) {
        state = same ? 'Serving the saved draft (names your production host, as intended)' : 'Serving an older version (names your production host)';
        cls = same ? 'pass' : 'warn';
      } else if (!usable) {
        const failed = results.filter((r) => r.level === MUST && r.ok === false).map((r) => r.id).join(', ');
        state = `Serving, but agents would reject it: ${failed}`;
        cls = 'fail';
      } else {
        state = same ? 'Serving the saved draft' : 'Serving a different version than the draft';
        cls = same ? 'pass' : 'warn';
      }
      if (!served.contentType.startsWith('application/json')) {
        state += ` · content-type ${served.contentType || 'missing'}`;
      }
    }
    li.append(el('span', { class: `served ${cls}`, text: state }));
    return li;
  }));
  list.append(...items);
  $('cors').hidden = blocked === 0;
}

function renderButtons() {
  const publishable = isPublishable(checkText(currentText()));
  const loaded = !!app.source;
  $('save').disabled = app.busy || !loaded || !app.canWrite.source;
  $('preview-btn').disabled = app.busy || !loaded || !publishable || !app.canWrite.source || !app.canWrite.preview;
  $('publish').disabled = app.busy || !loaded || !publishable || !app.canWrite.source || !app.canWrite.live;
  $('remove').disabled = app.busy || !loaded || !app.canWrite.source;
  $('add-cors').disabled = app.busy;
}

function render() {
  const text = currentText();
  const f = $('doc-form').elements;
  $('consent-hint').hidden = app.mode === 'json' || !f.gateway.checked || f.consent.checked;
  $('preview').textContent = text;
  renderChecks(text);
  renderState();
  renderButtons();
}

/* ---------- loading ---------- */

function hostOptions() {
  const list = $('host-options');
  list.replaceChildren(...app.hosts.map(({ host }) => el('option', { value: host })));
}

async function refreshStatus() {
  const status = await app.api.getStatus(app.org, app.site);
  app.status = status.ok ? status.data : null;
  const perms = (env) => app.status?.[env]?.permissions || [];
  app.canWrite.preview = perms('preview').includes('write');
  app.canWrite.live = perms('live').includes('write');
  if (!status.ok) log(`Couldn't read preview/live status (${status.status}): ${status.error}`, false);
}

async function load(org, site) {
  app.org = org;
  app.site = site;
  app.source = null;
  app.status = null;
  app.savedText = null;
  $('log').replaceChildren();
  notice('');
  const f = $('site-form').elements;
  f.org.value = org;
  f.site.value = site;
  document.querySelector('.poppy').setAttribute('aria-busy', 'true');

  const [config, source] = await Promise.all([
    app.api.getSiteConfig(org, site),
    app.api.getSource(org, site),
  ]);
  await refreshStatus();

  app.hosts = hostsFor(config.ok ? config.data : null, org, site);
  hostOptions();
  if (!config.ok) {
    notice(`Couldn't read the site config (${config.status}), so the production host is unknown. Enter it in Domain.`);
  }

  if (source.error) {
    notice(`Couldn't read the draft from Experience Workspace (${source.status}): ${source.error}`);
    document.querySelector('.poppy').setAttribute('aria-busy', 'false');
    return;
  }
  app.source = source;
  // Without an x-da-actions header, let the save itself report a missing permission.
  app.canWrite.source = !source.permissions || source.permissions.includes('write');
  if (!app.canWrite.source) notice('You can read this site in Experience Workspace but not write to it.');

  if (source.text) {
    app.savedText = source.text;
    let doc = null;
    try {
      doc = JSON.parse(source.text);
    } catch {
      // handled below: JSON mode shows the raw text
    }
    const parsed = doc ? parseDoc(doc) : { reason: 'The saved file is not valid JSON.' };
    if (parsed.state) {
      fillForm(parsed.state);
      setMode('form');
      // Keep the exact saved bytes when the form would format them differently.
      if (serialize(buildDoc(formState())) !== source.text) {
        $('json').value = source.text;
        setMode('json', 'The saved file is formatted differently from what the form writes. It is shown as saved; switch to the form to normalize it.');
      }
    } else {
      $('json').value = source.text;
      setMode('json', `${parsed.reason} It opens as JSON so nothing is dropped.`);
    }
  } else {
    const prod = app.hosts.find((h) => h.role === 'production');
    fillForm({
      name: prod?.host || site,
      domain: (prod || app.hosts[0]).host,
      browse: true,
      gateway: false,
    });
    setMode('form');
  }
  render();
  await renderHosts();
  document.querySelector('.poppy').setAttribute('aria-busy', 'false');
}

/* ---------- actions ---------- */

async function run(label, steps) {
  app.busy = true;
  renderButtons();
  $('log').replaceChildren();
  try {
    // eslint-disable-next-line no-restricted-syntax
    for (const [name, step] of steps) {
      // eslint-disable-next-line no-await-in-loop
      const result = await step();
      if (!result.ok) {
        log(`${name} failed (${result.status}): ${result.error}`, false);
        return false;
      }
      log(`${name}: done`);
    }
    log(`${label} complete.`);
    return true;
  } finally {
    app.busy = false;
    const source = await app.api.getSource(app.org, app.site);
    if (!source.error) {
      app.source = source;
      app.savedText = source.text;
    }
    await refreshStatus();
    render();
    await renderHosts();
  }
}

function saveStep() {
  return ['Save draft', () => app.api.putSource(app.org, app.site, currentText())];
}

const previewStep = () => ['Preview', () => app.api.aem(app.org, app.site, 'preview')];
const publishStep = () => ['Publish', () => app.api.aem(app.org, app.site, 'live')];

function blockedByChecks() {
  if (isPublishable(checkText(currentText()))) return false;
  log('Fix the failed checks first; agents would reject this file.', false);
  return true;
}

async function save() {
  await run('Save', [saveStep()]);
}

async function preview() {
  if (blockedByChecks()) return;
  await run('Preview', [saveStep(), previewStep()]);
}

async function publish() {
  if (blockedByChecks()) return;
  await run('Publish', [saveStep(), previewStep(), publishStep()]);
}

async function remove() {
  // eslint-disable-next-line no-alert
  const sure = window.confirm(`Remove ${WELL_KNOWN_PATH} from ${app.org}/${app.site}? Agents get a 404 again.`);
  if (!sure) return;
  await run('Remove', [
    ['Unpublish', () => app.api.aem(app.org, app.site, 'live', 'DELETE')],
    ['Unpreview', () => app.api.aem(app.org, app.site, 'preview', 'DELETE')],
    ['Delete draft', () => app.api.deleteSource(app.org, app.site)],
  ]);
}

async function addCors() {
  const current = await app.api.getHeaders(app.org, app.site);
  if (!current.ok) {
    log(`Couldn't read the site's header rules (${current.status}): ${current.error}`, false);
    return;
  }
  if (hasWellKnownCors(current.data)) {
    log('A header rule already covers /.well-known/. The CDN may still serve the old response for a while.');
    return;
  }
  await run('Header rule', [
    ['Add access-control-allow-origin for /.well-known/**', () => app.api.setHeaders(app.org, app.site, withWellKnownCors(current.data))],
    ['Republish so the header applies', () => app.api.aem(app.org, app.site, 'live')],
  ]);
}

/* ---------- start ---------- */

function wire() {
  $('site-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const org = f.org.value.trim();
    const site = f.site.value.trim();
    if (!org || !site) return;
    const hash = `/${org}/${site}`;
    app.actions?.setHash?.(hash);
    window.history.replaceState(null, '', `#${hash}`);
    load(org, site);
  });
  const form = $('doc-form');
  form.addEventListener('input', () => render());
  form.elements.gateway.addEventListener('change', () => { syncGatewayFields(); render(); });
  form.elements.name.addEventListener('change', () => {
    const f = form.elements;
    if (!f.gateway.checked) {
      const d = defaultDescriptions(f.name.value, f.domain.value);
      f.agentDescription.value = d.agent;
      f.mcpDescription.value = d.mcp;
    }
  });
  $('json').addEventListener('input', () => render());
  $('toggle-mode').addEventListener('click', toggleMode);
  $('save').addEventListener('click', save);
  $('preview-btn').addEventListener('click', preview);
  $('publish').addEventListener('click', publish);
  $('remove').addEventListener('click', remove);
  $('add-cors').addEventListener('click', addCors);
  $('recheck').addEventListener('click', () => renderHosts());
}

async function init() {
  wire();
  render();
  const timeout = new Promise((resolve) => { setTimeout(() => resolve(null), SDK_TIMEOUT_MS); });
  const sdk = await Promise.race([DA_SDK, timeout]);
  if (!sdk) {
    const target = targetFromHash();
    const href = `${APP_URL}${target ? `#/${target.org}/${target.site}` : '#/{org}/{site}'}`;
    notice(`Open this app inside Experience Workspace: ${href}`);
    document.querySelector('.poppy').setAttribute('aria-busy', 'false');
    return;
  }
  app.actions = sdk.actions;
  app.api = createApi(sdk.actions.daFetch);
  const target = targetFromHash();
  if (target) {
    await load(target.org, target.site);
  } else {
    notice('Enter the org and site to manage, for example from da.live/#/{org}/{site}.');
    document.querySelector('.poppy').setAttribute('aria-busy', 'false');
  }
}

init();
