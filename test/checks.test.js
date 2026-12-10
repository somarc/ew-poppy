import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkText, checkTasksText, checkOpenApiText, isPublishable, schemaErrors,
} from '../tools/poppy/checks.js';
import {
  buildDoc, buildTasks, buildOpenApi, serialize,
} from '../tools/poppy/doc.js';

const byId = (results) => Object.fromEntries(results.map((r) => [r.id, r]));
const text = (doc) => serialize(doc);

// Served by wknd.site (AEM Cloud Service) on 2026-12-10; the kit validator passes it.
const WKND = '{"protocol_version": "1.0", "organization": {"name": "wknd.site", "domain": "wknd.site"}, "agent": {"protocols": [{"type": "poppy", "endpoint": "https://wknd.site/aem/poppy/agent", "description": "guide"}]}, "web": {}, "apis": [{"type": "mcp", "url": "https://wknd.site/aem/poppy/mcp", "description": "search"}], "tasks": {"endpoint": "https://wknd.site/aem/poppy/tasks.json"}}';

// Published on somarc/da-oak through api.aem.live; the kit validator passed it 12/12.
const DA_OAK = '{"protocol_version":"1.0","organization":{"name":"da-oak sandbox (Poppy EDS test)","domain":"main--da-oak--somarc.aem.live"},"web":{}}\n';

test('live examples pass every MUST check on their own host', () => {
  assert.equal(isPublishable(checkText(WKND, { host: 'wknd.site' })), true);
  assert.equal(isPublishable(checkText(DA_OAK, { host: 'main--da-oak--somarc.aem.live' })), true);
});

test('documents the form writes are publishable', () => {
  const state = {
    name: 'Example', domain: 'www.example.com', browse: true, org: 'acme', site: 'web',
  };
  [false, true].forEach((gateway) => {
    const results = checkText(text(buildDoc({ ...state, gateway })), { host: 'www.example.com' });
    assert.equal(isPublishable(results), true, JSON.stringify(results.filter((r) => r.ok === false)));
  });
});

test('domain must equal the serving host; www and apex differ', () => {
  const r = byId(checkText(text(buildDoc({ name: 'F', domain: 'www.frescopa.coffee', browse: true })), { host: 'www.frescopacoffee.com' }));
  assert.equal(r['discovery.domain-matches-host'].ok, false);
  const apex = byId(checkText(text(buildDoc({ name: 'E', domain: 'example.com', browse: true })), { host: 'www.example.com' }));
  assert.equal(apex['discovery.domain-matches-host'].ok, false);
  const nohost = byId(checkText(text(buildDoc({ name: 'E', domain: 'example.com', browse: true }))));
  assert.equal(nohost['discovery.domain-matches-host'].ok, null);
});

test('protocol_version must be the published 1.0', () => {
  const doc = JSON.parse(DA_OAK);
  doc.protocol_version = '1.1';
  assert.equal(byId(checkText(text(doc)))['discovery.protocol-version'].ok, false);
});

test('web.disabled needs an agent or APIs', () => {
  const doc = { protocol_version: '1.0', organization: { name: 'E', domain: 'example.com' }, web: { disabled: true } };
  assert.equal(byId(checkText(text(doc)))['discovery.web-disabled'].ok, false);
});

test('no interface at all fails', () => {
  const doc = { protocol_version: '1.0', organization: { name: 'E', domain: 'example.com' } };
  assert.equal(byId(checkText(text(doc)))['discovery.interface-present'].ok, false);
});

test('web.unscoped needs a browser session endpoint', () => {
  const doc = { protocol_version: '1.0', organization: { name: 'E', domain: 'example.com' }, web: { unscoped: true } };
  assert.equal(byId(checkText(text(doc)))['discovery.web-unscoped'].ok, false);
});

test('extension names are protocol names or start with a domain', () => {
  const doc = {
    protocol_version: '1.0',
    organization: { name: 'E', domain: 'example.com' },
    web: {},
    extensions: { links: [{ version: '1' }], 'gift-wrap': [{ version: '1' }], 'example.com/gift-wrap': [{ version: '1' }] },
  };
  const r = byId(checkText(text(doc)))['discovery.extension-names'];
  assert.equal(r.ok, false);
  assert.match(r.message, /gift-wrap/);
  assert.doesNotMatch(r.message, /example\.com\/gift-wrap/);
});

test('auth.disabled conflicts with signed_in access', () => {
  const doc = {
    protocol_version: '1.0',
    organization: { name: 'E', domain: 'example.com' },
    auth: { disabled: true },
    agent: { protocols: [{ type: 'poppy', endpoint: 'https://example.com/a', description: 'd', access: 'signed_in' }] },
  };
  assert.equal(byId(checkText(text(doc)))['discovery.sign-in-disabled'].ok, false);
});

test('schema: https URLs, host-only domain, non-empty descriptions', () => {
  const errs = schemaErrors({
    protocol_version: '1.0',
    organization: { name: '', domain: 'https://example.com/', logo_uri: 'http://example.com/l.png' },
    apis: [{ type: 'mcp', url: 'http://example.com/mcp', description: '' }],
    web: { disabled: 'yes' },
  });
  ['organization.name', 'organization.domain', 'organization.logo_uri', 'apis[0].url', 'apis[0].description', 'web.disabled']
    .forEach((p) => assert.ok(errs.some((e) => e.startsWith(p)), `${p} in ${errs.join(' | ')}`));
});

test('not JSON, or not an object, stops early', () => {
  assert.equal(byId(checkText('{nope'))['discovery.json'].ok, false);
  assert.equal(byId(checkText('[]'))['discovery.json'].ok, false);
  assert.equal(isPublishable(checkText('{nope')), false);
});

test('a missing logo and a large file are warnings, not blockers', () => {
  const results = checkText(DA_OAK, { host: 'main--da-oak--somarc.aem.live' });
  assert.equal(byId(results)['app.logo'].ok, false);
  assert.equal(isPublishable(results), true);
  const big = JSON.parse(DA_OAK);
  big.organization.name = 'x'.repeat(110 * 1024);
  const bigResults = byId(checkText(text(big)));
  assert.equal(bigResults['app.size'].ok, false);
});

test('tasks.json the editor writes passes; broken alternatives fail', () => {
  const state = {
    domain: 'www.example.com', org: 'acme', site: 'web', gateway: true,
    tasks: [{ task: 'Open an account', instructions: 'In a branch.', url: 'https://www.example.com/open' }, { task: 'Close an account' }],
  };
  assert.equal(isPublishable(checkTasksText(text(buildTasks(state)))), true);
  const bad = byId(checkTasksText(JSON.stringify({
    excluded_tasks: [{ task: '' }, { task: 'x', alternative: {} }, { task: 'y', alternative: { references: [{ type: 'web', url: 'http://x' }] } }],
    feedback: { endpoint: 'ftp://x' },
  })))['tasks.schema'];
  assert.equal(bad.ok, false);
  ['excluded_tasks[0].task', 'excluded_tasks[1].alternative', 'excluded_tasks[2].alternative.references[0].url', 'feedback.endpoint']
    .forEach((p) => assert.match(bad.message, new RegExp(p.replace(/[[\].]/g, '\\$&'))));
});

test('openapi.json the editor writes passes the kit checks; others fail', () => {
  const oas = buildOpenApi({
    name: 'Example', domain: 'www.example.com', siteData: { enabled: true, index: true, sheets: [{ path: '/stores' }, { path: '/faq', columns: ['Q', 'A'] }] },
  });
  const r = byId(checkOpenApiText(text(oas)));
  assert.equal(r['openapi.version'].ok, true);
  assert.match(r['app.openapi-operations'].message, /listPages, getStores, getFaq/);
  assert.equal(byId(checkOpenApiText('{"swagger":"2.0","paths":{}}'))['openapi.version'].ok, false);
  assert.equal(byId(checkOpenApiText('{"openapi":"3.1.0","info":{"title":"t","version":"1"},"servers":[{"url":"https://x.example"}],"paths":{}}'))['app.openapi-operations'].ok, false);
});
