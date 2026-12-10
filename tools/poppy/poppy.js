import DA_SDK from 'https://da.live/nx/utils/sdk.js';
import {
  FILES, INDEX_PATH, buildDoc, buildOpenApi, buildTasks, defaultDescriptions, hostsFor,
  parseDoc, parseOpenApi, parseTasks, serialize, sheetColumns, sheetPath,
} from './doc.js';
import {
  checkText, checkTasksText, checkOpenApiText, isPublishable, MUST,
} from './checks.js';
import {
  createApi, fetchServed, hasWellKnownCors, withWellKnownCors,
} from './api.js';

const SDK_TIMEOUT_MS = 4000;
const APP_URL = 'https://da.live/app/somarc/ew-poppy/tools/poppy';
const file = (key) => FILES.find((f) => f.key === key);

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
  mode: 'form', // poppy.json editor: 'form' | 'json'
  sources: {}, // key -> { status, text, lastModified, permissions }
  statuses: {}, // key -> api.aem.live status data, or null
  tasks: [], // [{ task, instructions, url }]
  sheets: [], // [{ path, description, columns, state }]
  hasIndex: false,
  tasksLocked: '', // reason the tasks editor can't represent tasks.json
  openapiLocked: '', // reason the site data editor can't represent openapi.json
  apiDescription: '', // poppy.json's description of a locked openapi.json
  view: 'poppy',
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

function formatTime(value) {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
}

function targetFromHash() {
  const m = window.location.hash.match(/^#\/([^/]+)\/([^/?#]+)/);
  return m ? { org: decodeURIComponent(m[1]), site: decodeURIComponent(m[2]) } : null;
}

/* ---------- state ---------- */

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
    tasks: app.tasksLocked ? [] : app.tasks,
    keepTasksFile: !!app.tasksLocked,
    keepOpenApiFile: !!app.openapiLocked,
    siteData: {
      enabled: $('data-enabled').checked && !app.openapiLocked,
      description: app.openapiLocked ? app.apiDescription : $('data-description').value,
      index: app.hasIndex,
      sheets: app.sheets,
    },
  };
}

/** The exact text of each file that would be published (null: the file is not needed). */
function currentTexts() {
  const state = formState();
  const tasks = buildTasks(state);
  const openapi = buildOpenApi(state);
  return {
    poppy: app.mode === 'json' ? $('json').value : serialize(buildDoc(state)),
    tasks: app.tasksLocked ? app.sources.tasks?.text ?? null : tasks && serialize(tasks),
    openapi: app.openapiLocked ? app.sources.openapi?.text ?? null : openapi && serialize(openapi),
  };
}

function checkGroups(texts) {
  const groups = [{ key: 'poppy', results: checkText(texts.poppy) }];
  if (texts.tasks) groups.push({ key: 'tasks', results: checkTasksText(texts.tasks) });
  if (texts.openapi) groups.push({ key: 'openapi', results: checkOpenApiText(texts.openapi) });
  return groups;
}

const publishable = (groups) => groups.every((g) => isPublishable(g.results));

/* ---------- discovery form ---------- */

function syncGatewayFields() {
  const f = $('doc-form').elements;
  document.querySelectorAll('[data-gateway]').forEach((node) => {
    node.hidden = !f.gateway.checked;
  });
}

function fillForm(state) {
  const f = $('doc-form').elements;
  f.name.value = state.name || '';
  f.domain.value = state.domain || '';
  f.logoUri.value = state.logoUri || '';
  f.browse.checked = state.browse !== false;
  f.gateway.checked = !!state.gateway;
  f.consent.checked = !!state.gateway;
  const defaults = defaultDescriptions(state.name, state.domain, { index: app.hasIndex });
  f.agentDescription.value = state.agentDescription || defaults.agent;
  f.mcpDescription.value = state.mcpDescription || defaults.mcp;
  $('data-enabled').checked = !!state.siteData?.enabled;
  $('data-description').value = state.siteData?.description || defaults.siteData;
  syncGatewayFields();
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
    $('json').value = currentTexts().poppy;
    setMode('json', 'Tasks and site data are still published from their sections; keep their URLs in this JSON if you want agents to find them.');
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

/* ---------- tasks and sheets editors ---------- */

function bindRow(li, item, onChange) {
  li.querySelectorAll('[data-k]').forEach((input) => {
    input.value = item[input.dataset.k] || '';
    input.addEventListener('input', () => {
      item[input.dataset.k] = input.value;
      render();
    });
    if (onChange) input.addEventListener('change', () => onChange(input.dataset.k));
  });
}

function renderTaskRows() {
  const list = $('tasks');
  list.replaceChildren();
  $('tasks-locked').textContent = app.tasksLocked;
  $('tasks-locked').hidden = !app.tasksLocked;
  $('add-task').hidden = !!app.tasksLocked;
  if (app.tasksLocked) return;
  app.tasks.forEach((task, i) => {
    const li = $('task-row').content.firstElementChild.cloneNode(true);
    bindRow(li, task);
    li.querySelector('.remove-row').addEventListener('click', () => {
      app.tasks.splice(i, 1);
      renderTaskRows();
      render();
    });
    list.append(li);
  });
}

async function inspectSheet(sheet) {
  const path = sheetPath(sheet.path);
  if (!path) {
    sheet.state = sheet.path ? { cls: 'fail', text: 'Use a sheet path such as /stores.' } : null;
    return;
  }
  sheet.path = path;
  const [source, status] = await Promise.all([
    app.api.getSource(app.org, app.site, path),
    app.api.getStatus(app.org, app.site, path),
  ]);
  const live = status.ok && status.data.live?.status === 200;
  let columns = [];
  if (source.text) {
    try {
      columns = sheetColumns(JSON.parse(source.text));
    } catch {
      columns = [];
    }
  }
  sheet.columns = columns;
  if (!live) {
    sheet.state = { cls: 'fail', text: `${path} is not published, so agents would get a 404. Publish the sheet first.` };
  } else {
    sheet.state = {
      cls: 'pass',
      text: columns.length ? `Published · columns: ${columns.join(', ')}` : 'Published · columns not known (multi-sheet or not in Experience Workspace)',
    };
  }
}

function renderSheetRows() {
  const list = $('sheets');
  list.replaceChildren();
  const enabled = $('data-enabled').checked && !app.openapiLocked;
  $('data-locked').textContent = app.openapiLocked;
  $('data-locked').hidden = !app.openapiLocked;
  $('data-fields').hidden = !enabled;
  $('index-state').textContent = app.hasIndex
    ? 'Page index: /query-index.json is published, so agents get listPages.'
    : 'No page index: this site does not publish /query-index.json.';
  $('index-state').className = `index-state ${app.hasIndex ? 'pass' : 'warn'}`;
  app.sheets.forEach((sheet, i) => {
    const li = $('sheet-row').content.firstElementChild.cloneNode(true);
    bindRow(li, sheet, async (k) => {
      if (k !== 'path') return;
      await inspectSheet(sheet);
      renderSheetRows();
      render();
    });
    const state = li.querySelector('[data-state]');
    state.textContent = sheet.state?.text || '';
    state.className = `sheet-state ${sheet.state?.cls || ''}`;
    li.querySelector('.remove-row').addEventListener('click', () => {
      app.sheets.splice(i, 1);
      renderSheetRows();
      render();
    });
    list.append(li);
  });
}

/* ---------- rendering ---------- */

function renderChecks(groups) {
  const box = $('checks');
  box.replaceChildren();
  groups.forEach(({ key, results }) => {
    const list = el('ul', { class: 'checks' });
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
    box.append(el('h4', { text: file(key).label }), list);
  });
}

function renderTabs(texts) {
  const tabs = $('file-tabs');
  tabs.replaceChildren();
  if (texts[app.view] === null) app.view = 'poppy';
  ['poppy', 'tasks', 'openapi'].filter((k) => texts[k] !== null).forEach((k) => {
    const b = el('button', {
      type: 'button', role: 'tab', class: 'tab', 'aria-controls': 'preview', 'aria-selected': String(app.view === k), text: file(k).label,
    });
    b.addEventListener('click', () => { app.view = k; render(); });
    tabs.append(b);
  });
  $('preview').textContent = texts[app.view];
}

function envCell(key, env) {
  const s = app.statuses[key]?.[env];
  if (!s || s.status !== 200) return { text: '—', cls: '' };
  const current = app.sources[key]?.lastModified && s.sourceLastModified === app.sources[key].lastModified;
  return { text: `${current ? '✓' : '!'} ${formatTime(s.lastModified)}`, cls: current ? 'pass' : 'warn' };
}

function renderState(texts) {
  const body = $('state');
  body.replaceChildren();
  if (!app.org) return;
  let stale = false;
  ['poppy', 'tasks', 'openapi'].forEach((key) => {
    const source = app.sources[key];
    const exists = source?.status === 200;
    const needed = texts[key] !== null;
    if (!exists && !needed) return;
    let draft;
    let cls;
    if (!needed) { draft = 'Not needed · removed on publish'; cls = 'warn'; } else if (!exists) { draft = 'Not saved'; cls = 'fail'; } else if (texts[key] !== source.text) { draft = `Changed · saved ${formatTime(source.lastModified)}`; cls = 'warn'; } else { draft = `Saved ${formatTime(source.lastModified)}`; cls = 'pass'; }
    const preview = envCell(key, 'preview');
    const live = envCell(key, 'live');
    if (preview.cls === 'warn' || live.cls === 'warn') stale = true;
    body.append(el(
      'tr',
      {},
      el('th', { scope: 'row', text: file(key).label }),
      el('td', { class: cls, text: draft }),
      el('td', { class: preview.cls, text: preview.text }),
      el('td', { class: live.cls, text: live.text }),
    ));
  });
  $('state-note').textContent = stale ? '! means older than the saved draft: preview or publish again.' : '';
  $('state-note').hidden = !stale;
}

function domainOf(text) {
  try {
    return JSON.parse(text)?.organization?.domain?.toLowerCase() || '';
  } catch {
    return '';
  }
}

async function servedLine(host, key) {
  const served = await fetchServed(host, file(key).path);
  if (served.blocked) return { blocked: true };
  const saved = app.sources[key]?.text;
  if (served.status !== 200) return { cls: 'fail', text: `${file(key).label}: HTTP ${served.status}` };
  return served.text === saved
    ? { cls: 'pass', text: `${file(key).label}: serving the saved draft` }
    : { cls: 'warn', text: `${file(key).label}: serving a different version` };
}

async function renderHosts() {
  const list = $('hosts');
  list.replaceChildren();
  const prodHost = app.hosts.find((h) => h.role === 'production')?.host;
  const liveKeys = ['tasks', 'openapi'].filter((k) => app.statuses[k]?.live?.status === 200);
  let blocked = 0;
  const items = await Promise.all(app.hosts.map(async ({ host, role }) => {
    const served = await fetchServed(host, file('poppy').path);
    const li = el('li', { class: 'host' });
    li.append(
      el('a', {
        href: served.url, target: '_blank', rel: 'noopener', text: host,
      }),
      el('span', { class: 'role', text: role === 'production' ? 'production' : 'Adobe origin' }),
    );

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
      const same = served.text === app.sources.poppy?.text;
      const namesProd = prodHost && domainOf(served.text) === prodHost;
      if (!usable && role === 'origin' && domainCheck?.ok === false && namesProd
        && isPublishable(results.filter((r) => r !== domainCheck))) {
        state = same ? 'poppy.json: serving the saved draft (names your production host, as intended)' : 'poppy.json: serving an older version';
        cls = same ? 'pass' : 'warn';
      } else if (!usable) {
        const failed = results.filter((r) => r.level === MUST && r.ok === false).map((r) => r.id).join(', ');
        state = `poppy.json: agents would reject it (${failed})`;
        cls = 'fail';
      } else {
        state = same ? 'poppy.json: serving the saved draft' : 'poppy.json: serving a different version';
        cls = same ? 'pass' : 'warn';
      }
      if (!served.contentType.startsWith('application/json')) {
        state += ` · content-type ${served.contentType || 'missing'}`;
      }
    }
    li.append(el('span', { class: `served ${cls}`, text: state }));
    if (!served.blocked && served.status === 200) {
      const lines = await Promise.all(liveKeys.map((k) => servedLine(host, k)));
      lines.filter((l) => !l.blocked).forEach((l) => li.append(el('span', { class: `served ${l.cls}`, text: l.text })));
    }
    return li;
  }));
  list.append(...items);
  $('cors').hidden = blocked === 0;
}

function renderButtons(groups) {
  const ok = publishable(groups);
  const loaded = !!app.sources.poppy;
  $('save').disabled = app.busy || !loaded || !app.canWrite.source;
  $('preview-btn').disabled = app.busy || !loaded || !ok || !app.canWrite.source || !app.canWrite.preview;
  $('publish').disabled = app.busy || !loaded || !ok || !app.canWrite.source || !app.canWrite.live;
  $('remove').disabled = app.busy || !loaded || !app.canWrite.source;
  $('add-cors').disabled = app.busy;
}

function render() {
  const texts = currentTexts();
  const f = $('doc-form').elements;
  $('consent-hint').hidden = app.mode === 'json' || !f.gateway.checked || f.consent.checked;
  const groups = checkGroups(texts);
  renderTabs(texts);
  renderChecks(groups);
  renderState(texts);
  renderButtons(groups);
}

/* ---------- loading ---------- */

async function refreshStatus() {
  const results = await Promise.all(FILES.map((f) => app.api.getStatus(app.org, app.site, f.path)));
  FILES.forEach((f, i) => { app.statuses[f.key] = results[i].ok ? results[i].data : null; });
  const perms = (env) => app.statuses.poppy?.[env]?.permissions || [];
  app.canWrite.preview = perms('preview').includes('write');
  app.canWrite.live = perms('live').includes('write');
  if (!results[2].ok) log(`Couldn't read preview/live status (${results[2].status}): ${results[2].error}`, false);
}

async function refreshSources() {
  const results = await Promise.all(FILES.map((f) => app.api.getSource(app.org, app.site, f.path)));
  FILES.forEach((f, i) => { if (!results[i].error) app.sources[f.key] = results[i]; });
}

function loadTasks() {
  app.tasks = [];
  app.tasksLocked = '';
  const { text } = app.sources.tasks || {};
  if (!text) return;
  try {
    const parsed = parseTasks(JSON.parse(text));
    if (parsed.tasks) app.tasks = parsed.tasks;
    else app.tasksLocked = parsed.reason;
  } catch {
    app.tasksLocked = 'tasks.json is not valid JSON, so it is left as is.';
  }
}

function loadOpenApi() {
  app.sheets = [];
  app.openapiLocked = '';
  const { text } = app.sources.openapi || {};
  if (!text) return false;
  try {
    const parsed = parseOpenApi(JSON.parse(text));
    if (parsed.sheets) {
      app.sheets = parsed.sheets.map((s) => ({ ...s }));
      return true;
    }
    app.openapiLocked = parsed.reason;
  } catch {
    app.openapiLocked = 'openapi.json is not valid JSON, so it is left as is.';
  }
  return false;
}

async function load(org, site) {
  Object.assign(app, {
    org, site, sources: {}, statuses: {}, view: 'poppy',
  });
  $('log').replaceChildren();
  notice('');
  const f = $('site-form').elements;
  f.org.value = org;
  f.site.value = site;
  document.querySelector('.poppy').setAttribute('aria-busy', 'true');

  const [config, index, sheets] = await Promise.all([
    app.api.getSiteConfig(org, site),
    app.api.getStatus(org, site, INDEX_PATH),
    app.api.listSheets(org, site, '/'),
    refreshSources(),
    refreshStatus(),
  ]);
  app.hasIndex = index.ok && index.data.live?.status === 200;
  $('sheet-options').replaceChildren(...sheets.map((p) => el('option', { value: p })));
  app.hosts = hostsFor(config.ok ? config.data : null, org, site);
  $('host-options').replaceChildren(...app.hosts.map(({ host }) => el('option', { value: host })));
  if (!config.ok) {
    notice(`Couldn't read the site config (${config.status}), so the production host is unknown. Enter it in Domain.`);
  }

  const source = app.sources.poppy;
  if (!source) {
    notice('Couldn\'t read the drafts from Experience Workspace. Check that you have access to this site.');
    document.querySelector('.poppy').setAttribute('aria-busy', 'false');
    return;
  }
  // Without an x-da-actions header, let the save itself report a missing permission.
  app.canWrite.source = !source.permissions || source.permissions.includes('write');
  if (!app.canWrite.source) notice('You can read this site in Experience Workspace but not write to it.');

  loadTasks();
  loadOpenApi();
  await Promise.all(app.sheets.map(inspectSheet));

  if (source.text) {
    let doc = null;
    try {
      doc = JSON.parse(source.text);
    } catch {
      // handled below: JSON mode shows the raw text
    }
    const parsed = doc ? parseDoc(doc) : { reason: 'The saved file is not valid JSON.' };
    if (parsed.state) {
      app.apiDescription = parsed.state.siteData.description;
      fillForm(parsed.state);
      setMode('form');
      // Keep the exact saved bytes when the form would write them differently.
      if (serialize(buildDoc(formState())) !== source.text) {
        $('json').value = source.text;
        setMode('json', 'The saved file differs from what the form writes. It is shown as saved; switch to the form to normalize it.');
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
      siteData: { enabled: app.hasIndex, description: '' },
    });
    setMode('form');
  }
  renderTaskRows();
  renderSheetRows();
  render();
  await renderHosts();
  document.querySelector('.poppy').setAttribute('aria-busy', 'false');
}

/* ---------- actions ---------- */

async function run(label, steps) {
  app.busy = true;
  render();
  $('log').replaceChildren();
  let succeeded = false;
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
    succeeded = true;
    return true;
  } finally {
    app.busy = false;
    await refreshSources();
    // Reload the editors from what is now saved, but never drop edits after a failed step.
    if (succeeded) {
      loadTasks();
      if (loadOpenApi()) await Promise.all(app.sheets.map(inspectSheet));
    }
    await refreshStatus();
    renderTaskRows();
    renderSheetRows();
    render();
    await renderHosts();
  }
}

const orgOf = () => app.org;
const siteOf = () => app.site;

function saveStep(key, text) {
  return [`Save ${file(key).label}`, () => (text === app.sources[key]?.text
    ? Promise.resolve({ ok: true })
    : app.api.putSource(orgOf(), siteOf(), file(key).path, text))];
}
const envStep = (key, env, method = 'POST') => {
  const verb = { 'preview:POST': 'Preview', 'live:POST': 'Publish', 'live:DELETE': 'Unpublish', 'preview:DELETE': 'Unpreview' }[`${env}:${method}`];
  return [`${verb} ${file(key).label}`, () => app.api.aem(orgOf(), siteOf(), file(key).path, env, method)];
};
const deleteStep = (key) => [`Delete ${file(key).label} draft`, () => app.api.deleteSource(orgOf(), siteOf(), file(key).path)];
const exists = (key) => app.sources[key]?.status === 200
  || app.statuses[key]?.preview?.status === 200 || app.statuses[key]?.live?.status === 200;

/** Dependencies first, so poppy.json never points at a file that isn't there yet. */
function steps({ preview = false, publish = false } = {}) {
  const texts = currentTexts();
  const list = [];
  ['tasks', 'openapi', 'poppy'].forEach((key) => {
    if (texts[key] === null) return;
    list.push(saveStep(key, texts[key]));
    if (preview || publish) list.push(envStep(key, 'preview'));
    if (publish) list.push(envStep(key, 'live'));
  });
  if (publish) {
    ['tasks', 'openapi'].filter((k) => texts[k] === null && exists(k)).forEach((k) => {
      list.push(envStep(k, 'live', 'DELETE'), envStep(k, 'preview', 'DELETE'), deleteStep(k));
    });
  }
  return list;
}

function blockedByChecks() {
  if (publishable(checkGroups(currentTexts()))) return false;
  log('Fix the failed checks first; agents would reject these files.', false);
  return true;
}

async function save() {
  await run('Save', steps());
}

async function preview() {
  if (blockedByChecks()) return;
  await run('Preview', steps({ preview: true }));
}

async function publish() {
  if (blockedByChecks()) return;
  await run('Publish', steps({ publish: true }));
}

async function remove() {
  // eslint-disable-next-line no-alert
  const sure = window.confirm(`Remove all Poppy files from ${app.org}/${app.site}? Agents get a 404 again.`);
  if (!sure) return;
  const list = [];
  ['poppy', 'tasks', 'openapi'].filter(exists).forEach((k) => {
    list.push(envStep(k, 'live', 'DELETE'), envStep(k, 'preview', 'DELETE'), deleteStep(k));
  });
  await run('Remove', list);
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
  const republish = FILES.filter((f) => app.statuses[f.key]?.live?.status === 200).map((f) => envStep(f.key, 'live'));
  await run('Header rule', [
    ['Add access-control-allow-origin for /.well-known/**', () => app.api.setHeaders(app.org, app.site, withWellKnownCors(current.data))],
    ...republish,
  ]);
}

/* ---------- start ---------- */

function wire() {
  $('site-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const fe = e.target.elements;
    const org = fe.org.value.trim();
    const site = fe.site.value.trim();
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
    const fe = form.elements;
    const d = defaultDescriptions(fe.name.value, fe.domain.value);
    if (!fe.gateway.checked) {
      fe.agentDescription.value = d.agent;
      fe.mcpDescription.value = d.mcp;
    }
  });
  $('json').addEventListener('input', () => render());
  $('toggle-mode').addEventListener('click', toggleMode);
  $('add-task').addEventListener('click', () => {
    app.tasks.push({ task: '', instructions: '', url: '' });
    renderTaskRows();
    render();
    $('tasks').lastElementChild?.querySelector('input')?.focus();
  });
  $('data-enabled').addEventListener('change', () => { renderSheetRows(); render(); });
  $('data-description').addEventListener('input', () => render());
  $('add-sheet').addEventListener('click', () => {
    app.sheets.push({
      path: '', description: '', columns: [], state: null,
    });
    renderSheetRows();
    render();
    $('sheets').lastElementChild?.querySelector('input')?.focus();
  });
  $('save').addEventListener('click', save);
  $('preview-btn').addEventListener('click', preview);
  $('publish').addEventListener('click', publish);
  $('remove').addEventListener('click', remove);
  $('add-cors').addEventListener('click', addCors);
  $('recheck').addEventListener('click', () => renderHosts());
}

async function init() {
  wire();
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
