import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDoc, parseDoc, serialize, hostsFor, gatewayBase,
} from '../tools/poppy/doc.js';
import { withWellKnownCors, hasWellKnownCors } from '../tools/poppy/api.js';

const base = {
  name: 'Example', domain: 'www.example.com', browse: true, gateway: false, org: 'acme', site: 'web',
};

test('minimal document is web-only and has no Gateway endpoints', () => {
  assert.deepEqual(buildDoc(base), {
    protocol_version: '1.0',
    organization: { name: 'Example', domain: 'www.example.com' },
    web: {},
  });
});

test('domain is trimmed and lower-cased; empty logo is left out', () => {
  const doc = buildDoc({ ...base, domain: '  WWW.Example.COM ', logoUri: '  ' });
  assert.equal(doc.organization.domain, 'www.example.com');
  assert.equal('logo_uri' in doc.organization, false);
});

test('Gateway adds agent, MCP and tasks on the EDS site pattern', () => {
  const doc = buildDoc({ ...base, gateway: true });
  const gw = 'https://personal-agent-gateway.adobe.io/h/www.example.com/s/eds-acme--web/poppy';
  assert.equal(gatewayBase({ host: 'www.example.com', org: 'acme', site: 'web' }), gw);
  assert.equal(doc.agent.protocols[0].endpoint, `${gw}/agent`);
  assert.equal(doc.apis[0].url, `${gw}/mcp`);
  assert.equal(doc.tasks.endpoint, `${gw}/tasks.json`);
  assert.match(doc.agent.protocols[0].description, /Example's guide for personal agents/);
  assert.deepEqual(Object.keys(doc), ['protocol_version', 'organization', 'agent', 'web', 'apis', 'tasks']);
});

test('browse off writes web.disabled', () => {
  assert.deepEqual(buildDoc({ ...base, browse: false, gateway: true }).web, { disabled: true });
});

test('serialize is stable: 2-space JSON plus newline', () => {
  assert.equal(serialize({ a: 1 }), '{\n  "a": 1\n}\n');
});

test('parseDoc round-trips what the form writes', () => {
  [base, { ...base, gateway: true, logoUri: 'https://www.example.com/logo.png' }, { ...base, browse: false, gateway: true }]
    .forEach((state) => {
      const doc = buildDoc(state);
      const { state: parsed, reason } = parseDoc(doc);
      assert.equal(reason, undefined);
      assert.deepEqual(buildDoc({ ...parsed, org: 'acme', site: 'web' }), doc);
    });
});

test('parseDoc refuses what the form cannot represent, so nothing is dropped', () => {
  assert.match(parseDoc({ ...buildDoc(base), auth: { disabled: true } }).reason, /does not manage/);
  assert.match(parseDoc({ ...buildDoc(base), web: { browser_session_endpoint: 'https://x.example/b' } }).reason, /web has settings/);
  const other = {
    ...buildDoc(base),
    agent: { protocols: [{ type: 'poppy', endpoint: 'https://agents.example.com/a', description: 'x' }] },
  };
  assert.match(parseDoc(other).reason, /other than Adobe/);
  assert.match(parseDoc([]).reason, /not a JSON object/);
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
