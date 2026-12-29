import fs from 'node:fs';
import { scrubHar } from '../scrub-har.mjs';

const DEV = 'https://127.0.0.1:8005';
const PEM = (br, kind = 'CERTIFICATE') => `-----BEGIN ${ kind }-----${ br }MIIBszCCAVmgAwIBAgIUX${ br }-----END ${ kind }-----`;

const entry = (path, body, response = {}) => ({
  startedDateTime: '2026-12-22T10:00:00.000Z',
  request:         { method: 'GET', url: `${ DEV }${ path }` },
  response:        {
    status: 200, statusText: 'OK', content: { mimeType: 'application/json', text: typeof body === 'string' ? body : JSON.stringify(body) }, ...response
  }
});

/**
 * Scrub the entries, and index the parsed responses by path
 */
const scrub = (entries, options) => {
  const result = scrubHar({ log: { entries } }, options);
  const fixture = JSON.parse(result.json);
  const responses = Object.fromEntries(fixture.log.entries.map((e) => [e.request.url.replace('https://harvester.invalid', ''), e]));
  const body = (path) => JSON.parse(responses[path].response.content.text);

  return {
    ...result, fixture, responses, body
  };
};

const scrubOne = (body, options) => scrub([entry('/v1/things', body)], options).body('/v1/things');

describe('scrubHar', () => {
  describe('what it keeps', () => {
    it('keeps API calls with a JSON or text response, without headers or cookies', () => {
      const { fixture } = scrub([
        entry('/v1/things', {}, { headers: [{ name: 'set-cookie', value: 'R_SESS=abc' }], cookies: [{ name: 'R_SESS', value: 'abc' }] }),
        entry('/js/app.js', 'x'),
        entry('/v1/image', 'x', { content: { mimeType: 'image/png', text: 'x' } }),
        entry('/v3/tokens', { data: [] }),
        entry('/v3/clusters/local?action=generateKubeconfig', {}),
      ]);

      expect(fixture.log.entries.map((e) => e.request.url)).toStrictEqual(['https://harvester.invalid/v1/things']);
      expect(fixture.log.entries[0].response.headers).toStrictEqual([{ name: 'content-type', value: 'application/json' }]);
      expect(fixture.log.entries[0].response.cookies).toStrictEqual([]);
    });

    it('keeps the last response of a request', () => {
      expect(scrub([entry('/v1/things', { n: 1 }), entry('/v1/things', { n: 2 })]).body('/v1/things')).toStrictEqual({ n: 2 });
    });

    it('answers a redirect with the response of its target', () => {
      const redirect = entry('/v1/things/', '', { status: 301, redirectURL: '/v1/things' });

      expect(scrub([redirect, entry('/v1/things', { n: 1 })]).body('/v1/things/')).toStrictEqual({ n: 1 });
    });

    it('sorts by code unit, so the order does not depend on the locale of the machine', () => {
      const { fixture } = scrub(['/v1/chart', '/v1/cluster', '/v1/a_b', '/v1/aB', '/v1/ab'].map((path) => entry(path, {})));

      expect(fixture.log.entries.map((e) => e.request.url.split('/').pop())).toStrictEqual(['aB', 'a_b', 'ab', 'chart', 'cluster']);
    });

    it('keeps Secrets only from the namespaces of VMs', () => {
      const { body } = scrub([
        entry('/v1/harvester/kubevirt.io.virtualmachines', { data: [{ metadata: { namespace: 'default' } }] }),
        entry('/v1/harvester/secrets', {
          type: 'collection', resourceType: 'secret', count: 2, data: [{ id: 'default/a', metadata: { namespace: 'default' } }, { id: 'other/b', metadata: { namespace: 'other' } }]
        }),
      ]);

      expect(body('/v1/harvester/secrets').data.map((s) => s.id)).toStrictEqual(['default/a']);
      expect(body('/v1/harvester/secrets').count).toBe(1);
    });

    it('keeps only the given clusters', () => {
      const clusters = {
        type: 'collection', resourceType: 'management.cattle.io.cluster', data: [{ id: 'local' }, { id: 'c-abcde' }, { id: 'c-other' }]
      };

      expect(scrubOne(clusters, { clusters: ['local', 'c-abcde'] }).data.map((c) => c.id)).toStrictEqual(['local', 'c-abcde']);
    });
  });

  describe('what it redacts', () => {
    it.each([
      ['data', 'UkVEQUNURUQ='],
      ['stringData', 'REDACTED'],
    ])('redacts the %s of a Secret', (field, redacted) => {
      expect(scrubOne({ type: 'secret', [field]: { cloudInit: 'c2VjcmV0' } })[field]).toStrictEqual({ cloudInit: redacted });
    });

    it.each(['password', 'token', 'accessKeyId', 'secretAccessKey', 'privateKey', 'apiKey', 'client_secret'])('redacts %s', (key) => {
      expect(scrubOne({ [key]: 'hunter2' })).toStrictEqual({ [key]: 'REDACTED' });
    });

    it('redacts sensitive environment variables', () => {
      expect(scrubOne({ env: [{ name: 'DB_PASSWORD', value: 'hunter2' }, { name: 'LEVEL', value: 'info' }] }).env)
        .toStrictEqual([{ name: 'DB_PASSWORD', value: 'REDACTED' }, { name: 'LEVEL', value: 'info' }]);
    });

    it.each(['value', 'default'])('redacts the keys of a setting that keeps JSON with a certificate in its %s', (field) => {
      const target = JSON.stringify({
        cert: PEM('\n'), accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'hunter2', type: 's3'
      });
      const setting = scrubOne({
        id: 'backup-target', type: 'harvesterhci.io.setting', [field]: target, metadata: { name: 'backup-target', fields: ['backup-target', target, '5d'] }
      });
      const redacted = {
        cert: '-----BEGIN CERTIFICATE-----\nREDACTED\n-----END CERTIFICATE-----', accessKeyId: 'REDACTED', secretAccessKey: 'REDACTED', type: 's3'
      };

      expect(JSON.parse(setting[field])).toStrictEqual(redacted);
      expect(JSON.parse(setting.metadata.fields[1])).toStrictEqual(redacted);
    });

    it('empties the settings that identify the install, in the printer columns too', () => {
      const setting = scrubOne({
        id: 'cluster-registration-url', type: 'harvesterhci.io.setting', value: 'https://x/y', metadata: { fields: ['cluster-registration-url', 'https://x/y'] }
      });

      expect(setting.value).toBe('');
      expect(setting.metadata.fields).toStrictEqual(['cluster-registration-url', '']);
    });

    it.each([
      ['real', '\n'],
      ['escaped', '\\n'],
    ])('keeps %s line breaks around a redacted key', (_, br) => {
      expect(scrubOne({ text: `a: ${ PEM(br, 'RSA PRIVATE KEY') }` }).text).toBe(`a: -----BEGIN RSA PRIVATE KEY-----${ br }REDACTED${ br }-----END RSA PRIVATE KEY-----`);
    });

    it('redacts cloud-init passwords, SSH keys, e-mail addresses and import URLs', () => {
      const { text } = scrubOne({ text: '#cloud-config\npassword: hunter2\nssh_authorized_keys:\n  - ssh-rsa AAAAB3Nza alice@laptop\nowner: alice@corp.org\nurl: https://r.corp.org/v3/import/abcdef0123456789abcdef_c-abcde.yaml' });

      expect(text).toContain('password: REDACTED');
      expect(text).not.toMatch(/hunter2|AAAAB3Nza|alice|abcdef0123456789/);
    });

    it.each([
      ['password: hunter2', 'password: REDACTED'],
      ['password: "hunter2"', 'password: REDACTED'],
      ["  bootstrapPassword: 'hunter2'", '  bootstrapPassword: REDACTED'],
      ['- passwd: hunter 2', '- passwd: REDACTED'],
      ['token: 123456', 'token: REDACTED'],
      ['secretKey: a\\nname: b', 'secretKey: REDACTED\\nname: b'],
      ['lock_passwd: false', 'lock_passwd: false'],
      ['password:\n  secretName: a', 'password:\n  secretName: a'],
      ['existingSecret: grafana', 'existingSecret: grafana'],
      ['"token": <token>,', '"token": <token>,'],
    ])('cleans up YAML kept as a string: %j', (yaml, expected) => {
      expect(scrubOne({ valuesContent: `a: b\n${ yaml }\nc: d` }).valuesContent).toBe(`a: b\n${ expected }\nc: d`);
    });

    it('maps the same address to the same documentation address everywhere, and keeps loopback', () => {
      const { ip, url, local } = scrubOne({
        ip: '10.1.2.3', url: 'tcp://10.1.2.3:3260', local: '127.0.0.1'
      });

      expect(ip).toMatch(/^198\.51\.100\.\d+$/);
      expect(url).toBe(`tcp://${ ip }:3260`);
      expect(local).toBe('127.0.0.1');
    });

    it('removes copies of the applied object and managedFields', () => {
      const annotations = {
        'kubectl.kubernetes.io/last-applied-configuration': '{}', 'objectset.rio.cattle.io/applied': 'H4sI', b: 'c'
      };

      expect(scrubOne({
        metadata: {
          name: 'a', annotations, managedFields: [{}]
        }
      }).metadata)
        .toStrictEqual({ name: 'a', annotations: { b: 'c' } });
    });

    it('renames resources, in URLs too', () => {
      const { responses, body } = scrub([entry('/v1/things/alice-key', { id: 'alice-key' })], { renames: [['alice', 'keypair-1']] });

      expect(Object.keys(responses)).toStrictEqual(['/v1/things/keypair-1-key']);
      expect(body('/v1/things/keypair-1-key').id).toBe('keypair-1-key');
    });

    it('maps the host name of the backend, although it was recorded through the dev server', () => {
      const { body, leaks } = scrub([entry('/v1/things', { self: `${ DEV }/v1/things`, server: 'https://Rancher.corp.org/x' })], { backend: 'rancher.corp.org' });

      expect(body('/v1/things')).toStrictEqual({ self: 'https://harvester.invalid/v1/things', server: 'https://host1.example.com/x' });
      expect(leaks).toStrictEqual([]);
    });
  });

  describe('what it reports', () => {
    it.each([
      ['rancher token', 'kubeconfig-user token-abcde:bcdfghjklmnpqrstvwxz2456789bcdfghjklmnpqrstvwxz2456789'],
      ['jwt', 'eyJhbGciOiJSUzI1NiIs.eyJpc3MiOiJrdWJlcm5ldGVz'],
      ['session cookie', 'R_SESS=x'],
    ])('reports a %s, and where', (name, text) => {
      expect(scrub([entry('/v1/things', { text })]).leaks).toStrictEqual([`${ name } (GET /v1/things)`]);
    });

    it('takes a password with commas as one value, and does not repeat it', () => {
      const checks = ['a,hunter2'];

      expect(scrub([entry('/v1/things', { text: 'a and hunter2' })], { checks }).leaks).toStrictEqual([]);
      expect(scrub([entry('/v1/things', { text: 'x a,hunter2 x' })], { checks }).leaks).toStrictEqual(['checked value #1 (GET /v1/things)']);
    });
  });

  // Guards the fixtures themselves: one that was edited by hand, or written by an older clean-up, fails here
  it.each(['standalone', 'rancher'])('finds nothing left to clean up in the committed %s recording', (mode) => {
    const committed = fs.readFileSync(`cypress/recordings/${ mode }.har`, 'utf8');
    const { json, leaks } = scrubHar(JSON.parse(committed));

    expect(leaks).toStrictEqual([]);
    // Not toBe: a diff of 5 MB says nothing
    // eslint-disable-next-line jest/prefer-equality-matcher
    expect(`${ json }\n` === committed).toBe(true);
  });
});
