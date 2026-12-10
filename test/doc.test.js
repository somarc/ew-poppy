import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDoc, buildTasks, buildOpenApi, buildFiles, parseDoc, parseTasks, parseOpenApi,
  serialize, hostsFor, gatewayBase, sheetPath, operationId, sheetColumns,
  TASKS_PATH, OPENAPI_PATH,
} from '../tools/poppy/doc.js';
import { withWellKnownCors, hasWellKnownCors } from '../tools/poppy/api.js';

const base = {
  name: 'Example',
  domain: 'www.example.com',
  browse: true,
  gateway: false,
  org: 'acme',
  site: 'web',
  tasks: [],
  siteData: { enabled: false, index: false, sheets: [] },
};
const gw = 'https://personal-agent-gateway.adobe.io/h/www.example.com/s/eds-acme--web/poppy';
const task = { task: 'Open an account', instructions: 'Only in a branch.', url: 'https://www.example.com/open' };
const sheet = { path: '/stores', description: 'Store locations', columns: ['Name', 'City'] };

test('minimal document is web-only and has no Gateway endpoints', () => {
  assert.deepEqual(buildDoc(base), {
    protocol_version: '1.0',
    organization: { name: 'Example', domain: 'www.example.com' },
    web: {},
  });
  assert.deepEqual(buildFiles(base), { poppy: buildDoc(base), tasks: null, openapi: null });
});

test('domain is trimmed and lower-cased; empty logo is left out', () => {
  const doc = buildDoc({ ...base, domain: '  WWW.Example.COM ', logoUri: '  ' });
  assert.equal(doc.organization.domain, 'www.example.com');
  assert.equal('logo_uri' in doc.organization, false);
});

test('Gateway adds agent, MCP and tasks on the EDS site pattern', () => {
  const doc = buildDoc({ ...base, gateway: true });
  assert.equal(gatewayBase({ host: 'www.example.com', org: 'acme', site: 'web' }), gw);
  assert.equal(doc.agent.protocols[0].endpoint, `${gw}/agent`);
  assert.equal(doc.apis[0].url, `${gw}/mcp`);
  assert.equal(doc.tasks.endpoint, `${gw}/tasks.json`);
  assert.deepEqual(Object.keys(doc), ['protocol_version', 'organization', 'agent', 'web', 'apis', 'tasks']);
});

test('own tasks: tasks.json on the domain; Gateway feedback kept when consented', () => {
  const doc = buildDoc({ ...base, tasks: [task] });
  assert.equal(doc.tasks.endpoint, `https://www.example.com${TASKS_PATH}`);
  assert.deepEqual(buildTasks({ ...base, tasks: [task] }), {
    excluded_tasks: [{
      task: 'Open an account',
      alternative: { instructions: 'Only in a branch.', references: [{ type: 'web', url: 'https://www.example.com/open' }] },
    }],
  });
  const withGw = buildTasks({ ...base, gateway: true, tasks: [task, { task: 'Close an account' }, { task: '  ' }] });
  assert.equal(withGw.excluded_tasks.length, 2, 'blank rows are dropped');
  assert.deepEqual(withGw.excluded_tasks[1], { task: 'Close an account' });
  assert.deepEqual(withGw.feedback, { endpoint: `${gw}/feedback` });
  assert.equal(buildDoc({ ...base, gateway: true, tasks: [task] }).tasks.endpoint, `https://www.example.com${TASKS_PATH}`);
});

test('site data: OpenAPI of the page index and sheets, listed in apis', () => {
  const state = { ...base, siteData: { enabled: true, index: true, sheets: [sheet, { path: 'bad path' }] } };
  const oas = buildOpenApi(state);
  assert.equal(oas.openapi, '3.1.0');
  assert.deepEqual(oas.servers, [{ url: 'https://www.example.com' }]);
  assert.deepEqual(Object.keys(oas.paths), ['/query-index.json', '/stores.json']);
  assert.equal(oas.paths['/query-index.json'].get.operationId, 'listPages');
  assert.equal(oas.paths['/stores.json'].get.operationId, 'getStores');
  const rows = oas.paths['/stores.json'].get.responses[200].content['application/json'].schema.properties.data.items;
  assert.deepEqual(Object.keys(rows.properties), ['Name', 'City']);
  const doc = buildDoc(state);
  assert.deepEqual(doc.apis, [{
    type: 'openapi', url: `https://www.example.com${OPENAPI_PATH}`, description: doc.apis[0].description,
  }]);
  assert.match(doc.apis[0].description, /its list of pages and its data sheets/);
  assert.match(buildDoc({ ...state, siteData: { ...state.siteData, index: false } }).apis[0].description, /: its data sheets\./);
  assert.equal(buildOpenApi({ ...state, siteData: { ...state.siteData, enabled: false } }), null);
  assert.equal(buildOpenApi({ ...state, siteData: { enabled: true, index: false, sheets: [] } }), null);
});

test('sheet paths, operation ids and DA sheet columns', () => {
  assert.equal(sheetPath('stores'), '/stores.json');
  assert.equal(sheetPath('/Data/Store-List.json'), '/data/store-list.json');
  ['', '/.well-known/x', '/query-index', 'a b', '/../x', '/x?y=1'].forEach((p) => assert.equal(sheetPath(p), '', p));
  assert.equal(operationId('/data/store-list.json'), 'getDataStoreList');
  assert.deepEqual(sheetColumns({ total: 1, data: [{ Key: 'a', Text: 'b' }] }), ['Key', 'Text']);
  assert.deepEqual(sheetColumns({ ':names': ['a'], a: { data: [] } }), []);
});

test('serialize is stable: 2-space JSON plus newline', () => {
  assert.equal(serialize({ a: 1 }), '{\n  "a": 1\n}\n');
});

test('poppy.json, tasks.json and openapi.json round-trip through the parsers', () => {
  const states = [
    base,
    { ...base, gateway: true, logoUri: 'https://www.example.com/logo.png' },
    { ...base, browse: false, gateway: true },
    { ...base, tasks: [task, { task: 'Close an account', instructions: '', url: '' }] },
    {
      ...base, gateway: true, tasks: [task], siteData: { enabled: true, description: 'Stores and pages', index: true, sheets: [sheet] },
    },
  ];
  states.forEach((state) => {
    const files = buildFiles(state);
    const { state: parsed, reason } = parseDoc(files.poppy);
    assert.equal(reason, undefined);
    const tasks = files.tasks ? parseTasks(files.tasks).tasks : [];
    const data = files.openapi ? parseOpenApi(files.openapi) : { index: false, sheets: [] };
    const rebuilt = buildFiles({
      ...parsed, org: 'acme', site: 'web', tasks, siteData: { ...parsed.siteData, index: data.index, sheets: data.sheets },
    });
    assert.deepEqual(rebuilt, files);
  });
});

test('parsers refuse what the editors cannot represent, so nothing is dropped', () => {
  assert.match(parseDoc({ ...buildDoc(base), auth: { disabled: true } }).reason, /does not manage/);
  assert.match(parseDoc({ ...buildDoc(base), web: { browser_session_endpoint: 'https://x.example/b' } }).reason, /web has settings/);
  const other = {
    ...buildDoc(base),
    agent: { protocols: [{ type: 'poppy', endpoint: 'https://agents.example.com/a', description: 'x' }] },
  };
  assert.match(parseDoc(other).reason, /agent other than/);
  assert.match(parseDoc({ ...buildDoc(base), apis: [{ type: 'openapi', url: 'https://api.example.com/o.json', description: 'x' }] }).reason, /did not add/);
  assert.match(parseDoc([]).reason, /not a JSON object/);
  assert.match(parseTasks({ excluded_tasks: [], skill_index: {} }).reason, /skills/);
  assert.match(parseTasks({ excluded_tasks: [{ task: 'x', alternative: { references: [{ type: 'mcp', url: 'https://m', tool: 't' }] } }] }).reason, /API or MCP/);
  assert.match(parseOpenApi({ openapi: '3.1.0', paths: {} }).reason, /not written by this app/);
});

test('a file the editor cannot represent stays referenced', () => {
  const doc = buildDoc({ ...base, keepTasksFile: true, keepOpenApiFile: true });
  assert.equal(doc.tasks.endpoint, `https://www.example.com${TASKS_PATH}`);
  assert.equal(doc.apis[0].url, `https://www.example.com${OPENAPI_PATH}`);
});

test('hostsFor puts the production host first, then the Adobe origin', () => {
  assert.deepEqual(hostsFor({ cdn: { prod: { host: 'WWW.Example.com' } } }, 'acme', 'web'), [
    { host: 'www.example.com', role: 'production' },
    { host: 'main--web--acme.aem.live', role: 'origin' },
  ]);
  assert.deepEqual(hostsFor(null, 'acme', 'web'), [{ host: 'main--web--acme.aem.live', role: 'origin' }]);
});

test('CORS header rule is added once and keeps other rules', () => {
  const before = { '/blocks/**': [{ key: 'x-test', value: '1' }] };
  const after = withWellKnownCors(before);
  assert.deepEqual(after['/blocks/**'], before['/blocks/**']);
  assert.deepEqual(after['/.well-known/**'], [{ key: 'access-control-allow-origin', value: '*' }]);
  assert.deepEqual(withWellKnownCors(after), after);
  assert.equal('/.well-known/**' in before, false, 'input is not mutated');
  assert.equal(hasWellKnownCors(after), true);
  assert.equal(hasWellKnownCors({ '/**': [{ key: 'Access-Control-Allow-Origin', value: '*' }] }), true);
  assert.equal(hasWellKnownCors(before), false);
});
