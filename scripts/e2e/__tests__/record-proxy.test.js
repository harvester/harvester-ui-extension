import http from 'node:http';
import { startRecordingProxy } from '../record-proxy.mjs';

/**
 * Run `fn` with a proxy to a backend that gives the `responses`, by URL
 */
const withProxy = async(responses, options, fn) => {
  // What reached the backend
  const received = [];
  const backend = http.createServer((req, res) => {
    const { status = 200, headers = {}, body = {} } = responses[req.url] || {};

    received.push(`${ req.method } ${ req.url }`);
    req.resume();
    req.on('end', () => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    });
  });

  await new Promise((resolve) => backend.listen(0, '127.0.0.1', resolve));
  const proxy = await startRecordingProxy(new URL(`http://127.0.0.1:${ backend.address().port }`), 0, options);

  const request = (method, path, body = '') => new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: proxy.port, method, path, headers: { 'content-length': Buffer.byteLength(body) }
    }, (res) => {
      let text = '';

      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });

    req.on('error', reject);
    req.end(body);
  });

  try {
    await fn({
      received, request, entries: proxy.entries
    });
  } finally {
    proxy.close();
    backend.close();
    backend.closeAllConnections();
  }
};

describe('startRecordingProxy', () => {
  it('forwards and records reads', async() => {
    expect.assertions(3);
    await withProxy({ '/v1/things?limit=1': { body: { data: [1] } } }, {}, async({ received, request, entries }) => {
      await expect(request('GET', '/v1/things?limit=1')).resolves.toStrictEqual({ status: 200, text: '{"data":[1]}' });
      expect(received).toStrictEqual(['GET /v1/things?limit=1']);
      expect(entries.map((e) => [e.request.method, new URL(e.request.url).pathname, e.response.status, e.response.content.text]))
        .toStrictEqual([['GET', '/v1/things', 200, '{"data":[1]}']]);
    });
  });

  it.each([
    ['POST', 201],
    ['PUT', 200],
    ['PATCH', 200],
    ['DELETE', 200],
  ])('answers a %s itself, so it never reaches the backend', async(method, status) => {
    expect.assertions(2);
    await withProxy({}, {}, async({ received, request }) => {
      await expect(request(method, '/v1/userpreferences/user-abc', '{"theme":"dark"}')).resolves.toStrictEqual({ status, text: '{"theme":"dark"}' });
      expect(received).toStrictEqual([]);
    });
  });

  it.each([
    ['/v1/harvester/kubevirt.io.virtualmachines/default/vm?action=stop', false],
    ['/v3/clusters/local?action=generateKubeconfig', false],
    ['/v3/tokens', false],
    ['/v3/users?action=changepassword', false],
    ['/v3-public/localProviders/other?action=login', false],
    ['/v3-public/localProviders/local?action=login', true],
    ['/v1-public/login', true],
    ['/v3/tokens?action=logout', true],
    ['/v1/ext.cattle.io.selfuser', true],
  ])('lets POST %s through: %s', async(path, through) => {
    expect.assertions(1);
    await withProxy({}, {}, async({ received, request }) => {
      await request('POST', path, '{}');

      expect(received).toStrictEqual(through ? [`POST ${ path }`] : []);
    });
  });

  it('records where a redirect points to', async() => {
    expect.assertions(2);
    await withProxy({ '/v1/things/': { status: 301, headers: { location: '/v1/things' } } }, {}, async({ request, entries }) => {
      expect((await request('GET', '/v1/things/')).status).toBe(301);
      expect(entries[0].response.redirectURL).toBe('/v1/things');
    });
  });

  it('does not record other content', async() => {
    expect.assertions(1);
    await withProxy({ '/logo': { headers: { 'content-type': 'image/svg+xml' } } }, {}, async({ request, entries }) => {
      await request('GET', '/logo');

      expect(entries).toStrictEqual([]);
    });
  });

  describe('as an extension', () => {
    const feature = (id) => ({
      id, spec: { value: true }, status: { lockedValue: null }
    });
    const tables = feature('ui-configurable-tables');
    const tablesOff = {
      id: 'ui-configurable-tables', spec: { value: false }, status: { lockedValue: false }
    };

    it('hides the installed extensions', async() => {
      expect.assertions(2);
      await withProxy({ '/v1/uiplugins': { body: { entries: { harvester: {} } } } }, { asExtension: true }, async({ received, request }) => {
        expect((await request('GET', '/v1/uiplugins')).text).toBe('{"entries":{}}');
        expect(received).toStrictEqual([]);
      });
    });

    it.each([
      ['the list', '/v1/management.cattle.io.features?x=1', { data: [tables, feature('fleet')] }, { data: [tablesOff, feature('fleet')] }],
      ['one feature', '/v1/management.cattle.io.features/ui-configurable-tables', tables, tablesOff],
    ])('locks configurable tables off in %s, and records it like that', async(_, path, body, expected) => {
      expect.assertions(2);
      await withProxy({ [path]: { body } }, { asExtension: true }, async({ request, entries }) => {
        expect(JSON.parse((await request('GET', path)).text)).toStrictEqual(expected);
        expect(JSON.parse(entries[0].response.content.text)).toStrictEqual(expected);
      });
    });

    it.each([
      ['/v1/uiplugins', { entries: { harvester: {} } }],
      ['/v1/management.cattle.io.features', { data: [tables] }],
    ])('leaves %s alone for a standalone Harvester', async(path, body) => {
      expect.assertions(1);
      await withProxy({ [path]: { body } }, {}, async({ request }) => {
        expect(JSON.parse((await request('GET', path)).text)).toStrictEqual(body);
      });
    });
  });
});
