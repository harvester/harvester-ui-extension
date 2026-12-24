/**
 * Turn what scripts/e2e/record.mjs recorded against a real Harvester into a fixture that is safe to commit
 * and that the shell's dev server can replay (`HAR_FILE=... yarn dev`, see @rancher/shell/server/har-file.js).
 *
 * What it does:
 * - keeps only API calls (/v1, /v3, /k8s, ...) with a JSON or text response, and only the last
 *   response per method + URL, so replay does not depend on the order pages are visited in
 * - drops request headers, cookies and bodies, and every response header except content-type
 * - rewrites the dev server it was recorded through to https://harvester.invalid (the shell maps it back)
 * - keeps Secrets, ConfigMaps, Pods and ServiceAccounts only from namespaces that hold a VM, and with
 *   `clusters` only those clusters in Rancher's cluster lists, and only system namespaces in Rancher's own
 *   namespace list and counts
 * - drops personal preferences (saved views, dashboards) and the install's id
 * - redacts Secret data, password/token-like fields and settings (also in JSON or YAML kept as a string),
 *   PEM blocks, SSH keys, e-mail addresses and Rancher import URLs, maps every IP address to
 *   documentation ranges and the backend's and internal host names to example.com, and removes managedFields
 *   and the annotations with a copy of the applied object
 * - renames resources whose names give away people or internal systems, everywhere they appear (names, ids,
 *   links, references)
 * - reports anything that still looks sensitive, for the caller to refuse
 */
import net from 'node:net';

const BASE = 'https://harvester.invalid';
const LANDING = `${ BASE }/dashboard/harvester/c/local/harvesterhci.io.dashboard`;
const API_PATH = /^\/(v1|v1-public|v3|v3-public|k8s|meta|api|apis|rancherversion|version)(\/|\?|$)/;
const DROP_PATH = /^\/v3\/tokens|^\/v1\/ext\.cattle\.io\.tokens|generateKubeconfig|^\/v3-public\/localProviders|^\/v1-public\/login/;
const NAMESPACED_TRIM = ['secret', 'configmap', 'pod', 'serviceaccount'];
const CLUSTER_TRIM = ['management.cattle.io.cluster', 'provisioning.cattle.io.cluster', 'harvesterhci.io.management.cluster'];
const PUBLIC_SUSE_HOSTS = ['registry.suse.com', 'www.suse.com', 'documentation.suse.com', 'scc.suse.com', 'docs.harvesterhci.io'];
const REDACTED = 'REDACTED';
const REDACTED_B64 = Buffer.from(REDACTED).toString('base64');
const DUMMY_SSH_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHRlc3Qta2V5LWZvci1lMmUtZml4dHVyZXMtb25seQ user@example.com';

const SENSITIVE_KEY = /pass(word|wd)|private.?key|access.?key|secret.?key|api.?key|^(token|secret|credentials?)$|_(token|secret)$/i;
// The same keys in YAML kept as a string (cloud-init, chart values), where a line break can be escaped
const YAML_KEY = [
  /(?:^|\\n|\n)[ \t]*(?:-[ \t]+)?["']?/,
  /(?:[\w.-]*(?:pass(?:word|wd)|private.?key|access.?key|secret.?key|api.?key)[\w.-]*|token|secret|credentials?|[\w.-]*_(?:token|secret))/,
  /["']?[ \t]*:[ \t]+/,
].map((part) => part.source).join('');
// Not a flag or a <placeholder>, and not a block, a list or a map, which start with one of these characters
// or on a later line
const YAML_VALUE = [
  /(?!(?:true|false|null|<\w+>),?[ \t]*(?:$|\\n|\n))/,
  /(?:\\?"[^"\\\n]*\\?"|'[^'\n]*'|[^\s\\"'|>{[][^\\\n]*)/,
].map((part) => part.source).join('');
const SENSITIVE_YAML = new RegExp(`(${ YAML_KEY })${ YAML_VALUE }`, 'gi');
const SENSITIVE_ENV_NAME = /pass(word|wd)|secret|token|private.?key|access.?key|api.?key/i;
// Settings replaced in the recording: secrets and ids of the recorded install, and Rancher's dynamic
// content, which would otherwise make every replay call the recorded install's content endpoint
const SETTING_OVERRIDES = {
  'cluster-registration-url': '', 'install-uuid': '', 'ui-content-enabled': 'false', 'ui-content-endpoint': ''
};

// Preferences that are personal content rather than how pages behave
const PREFERENCE_DROP = ['custom-dashboards', 'configurable-views-saved', 'table-views', 'resource-table-views', 'last-namespace'];
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

// Addresses that identify nothing: loopback, "any", netmasks and the documentation ranges IPs are mapped to
const KEEP_IP = /^(127\.0\.0\.1|0\.0\.0\.0|255\.\d+\.\d+\.\d+|198\.51\.100\.\d+|203\.0\.113\.\d+|192\.0\.2\.\d+)$/;
const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;

const APPLIED_COPY = /last-applied|objectset\.rio\.cattle\.io\/applied/;

const typeOf = (obj) => (obj?.type || obj?.kind || '').toString().toLowerCase();
// Not localeCompare: its order depends on the machine's locale, and every recording would shuffle the file
const compare = (a, b) => (a < b ? -1 : Number(a > b));

const parseJsonString = (s) => {
  if (!/^\s*[{[]/.test(s)) {
    return undefined;
  }
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
};

/**
 * @param {object} har the recording, changed on the way
 * @param {object} options
 * @param {string} [options.backend] host name or address of the recorded Harvester or Rancher
 * @param {string[]} [options.clusters] in Rancher, the ids of the clusters to keep
 * @param {string[][]} [options.renames] [from, to] pairs
 * @param {string[]} [options.checks] more strings that must not be left, e.g. the password
 * @returns {{ json: string, leaks: string[], summary: string }} the fixture, what still looks sensitive in
 * it and where (never the value itself), and a line about what was done
 */
export function scrubHar(har, {
  backend = '', clusters: keepClusters = [], renames: givenRenames = [], checks = []
} = {}) {
  const renames = [...givenRenames];
  // The dev server, as the UI's requests and the links in the responses name it
  const recordHost = new URL(har.log.entries.find((e) => API_PATH.test(new URL(e.request.url).pathname)).request.url).origin;
  // Rancher's own namespaces name whatever else runs there: keep the system ones and the kept clusters'
  const keepRancherNamespace = (ns) => /^(default|local|kube-|cattle-|fleet-)/.test(ns) || keepClusters.some((c) => ns === c || ns.startsWith(`${ c }-`));

  // Consistent replacement maps, so the same IP or host is always rewritten to the same value
  const ipMap = new Map();
  const hostMap = new Map();
  const ipPools = ['198.51.100', '203.0.113', '192.0.2'];
  const mapIp = (ip) => {
    if (KEEP_IP.test(ip)) {
      return ip;
    }
    if (!ipMap.has(ip)) {
      const n = ipMap.size;

      ipMap.set(ip, `${ ipPools[Math.floor(n / 254) % ipPools.length] }.${ (n % 254) + 1 }`);
    }

    return ipMap.get(ip);
  };

  const mapHost = (host) => {
    if (PUBLIC_SUSE_HOSTS.includes(host.toLowerCase())) {
      return host;
    }
    if (!hostMap.has(host)) {
      hostMap.set(host, `host${ hostMap.size + 1 }.example.com`);
    }

    return hostMap.get(host);
  };

  // An address is mapped with the other IPs. A name without a dot could be part of anything
  const backendName = backend.includes('.') && !net.isIP(backend) ? new RegExp(backend.replaceAll('.', '\\.'), 'gi') : undefined;
  const rename = (s) => renames.reduce((acc, [from, to]) => acc.split(from).join(to), s);

  const scrubString = (s) => (backendName ? rename(s).replace(backendName, () => mapHost(backend)) : rename(s))
    .split(recordHost).join(BASE)
    .split(recordHost.replace('https://', 'wss://')).join(BASE.replace('https://', 'wss://'))
    // Line breaks stay as they were written, real or escaped: this can be JSON or YAML kept as a string
    .replace(/-----BEGIN ([A-Z ]+)-----((?:\\+[rn]|\s)*)[\s\S]*?-----END \1-----/g, (_, kind, br) => `-----BEGIN ${ kind }-----${ br }${ REDACTED }${ br }-----END ${ kind }-----`)
    .replace(/ssh-(rsa|ed25519|dss|ecdsa-sha2-nistp\d+) [A-Za-z0-9+/=]+( [^\s"\\]+)?/g, DUMMY_SSH_KEY)
    .replace(SENSITIVE_YAML, `$1${ REDACTED }`)
    .replace(/https?:\/\/[^\s"\\]+\/v3\/import\/[a-z0-9]+(_[a-z0-9-]+)?\.yaml/g, `https://rancher.example.com/v3/import/${ REDACTED }.yaml`)
    .replace(IPV4, mapIp)
    .replace(/\b[a-z0-9.-]+\.(suse\.(com|de|cz|cloud)|ui\.rancher\.space)\b/gi, mapHost)
    .replace(/[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+/gi, (m) => (m.endsWith('@example.com') ? m : 'user@example.com'));

  function scrubValue(value, key) {
    if (typeof value === 'string') {
      if (SENSITIVE_KEY.test(key || '') && value) {
        return REDACTED;
      }
      // Settings and annotations keep JSON as a string, and steve repeats a setting's in metadata.fields:
      // its keys say what is sensitive
      const parsed = parseJsonString(value);

      return parsed ? JSON.stringify(scrubValue(parsed)) : scrubString(value);
    }
    if (Array.isArray(value)) {
      return value.map((v) => scrubValue(v));
    }
    if (!value || typeof value !== 'object') {
      return value;
    }

    const out = {};

    for (const [k, v] of Object.entries(value)) {
      out[scrubString(k)] = scrubValue(v, k);
    }

    // Secret data never leaves the recording machine
    if (typeOf(value) === 'secret') {
      for (const field of ['data', 'stringData']) {
        if (out[field] && typeof out[field] === 'object') {
          out[field] = Object.fromEntries(Object.keys(out[field]).map((k) => [k, field === 'data' ? REDACTED_B64 : REDACTED]));
        }
      }
    }

    // Env vars and similar { name, value } pairs
    if (typeof out.name === 'string' && typeof out.value === 'string' && SENSITIVE_ENV_NAME.test(out.name)) {
      out.value = REDACTED;
    }

    if (/settings?$/.test(typeOf(value))) {
      const id = value.id || value.metadata?.name;

      if (id in SETTING_OVERRIDES) {
        out.value = SETTING_OVERRIDES[id];
        // steve repeats the value in the printer columns
        if (Array.isArray(out.metadata?.fields)) {
          out.metadata.fields = out.metadata.fields.map((f, i) => (i === 0 ? f : SETTING_OVERRIDES[id]));
        }
      }
    }

    if (typeOf(value) === 'userpreference' && out.data && typeof out.data === 'object') {
      PREFERENCE_DROP.forEach((pref) => delete out.data[pref]);
      if (keepClusters.length) {
        if (out.data.cluster && !keepClusters.includes(out.data.cluster)) {
          out.data.cluster = 'local';
        }
        for (const pref of ['recent-clusters', 'pinned-clusters', 'ns-by-cluster']) {
          try {
            const parsed = JSON.parse(out.data[pref]);

            out.data[pref] = JSON.stringify(Array.isArray(parsed) ? parsed.filter((id) => keepClusters.includes(id)) : Object.fromEntries(Object.entries(parsed).filter(([id]) => keepClusters.includes(id))));
          } catch {}
        }
      }
    }

    // Copies of the whole object, a Secret's data too: kubectl's last-applied-configuration, operators' own
    // (Longhorn, the logging operator) and Rancher's, which is compressed so nothing else here would see it
    if (out.metadata?.annotations) {
      Object.keys(out.metadata.annotations).filter((name) => APPLIED_COPY.test(name)).forEach((name) => delete out.metadata.annotations[name]);
    }
    // Server-side apply bookkeeping: nothing the UI shows, and bulky
    if (out.metadata?.managedFields) {
      delete out.metadata.managedFields;
    }

    return out;
  }

  // Last response per method + URL
  const latest = new Map();
  const redirects = [];

  for (const e of har.log.entries) {
    const url = new URL(e.request.url);
    const mime = (e.response.content?.mimeType || '').split(';')[0];

    if (!API_PATH.test(url.pathname) || DROP_PATH.test(url.pathname + url.search)) {
      continue;
    }
    if (e.response.status >= 300 && e.response.status < 400 && e.response.redirectURL) {
      redirects.push({ e, url });
      continue;
    }
    if (!['application/json', 'text/plain'].includes(mime) || typeof e.response.content?.text !== 'string') {
      continue;
    }
    if (e.response.content.encoding === 'base64') {
      e.response.content.text = Buffer.from(e.response.content.text, 'base64').toString('utf8');
    }

    latest.set(`${ e.request.method } ${ url.pathname }${ url.search }`, {
      e, url, mime
    });
  }

  // The replay can't redirect (e.g. Rancher's `.../management.cattle.io.settings/` to the URL without the
  // slash), so a redirect gets the response of where it pointed
  for (const { e, url } of redirects) {
    const target = new URL(e.response.redirectURL, url);
    const answer = latest.get(`${ e.request.method } ${ target.pathname }${ target.search }`);

    if (answer) {
      latest.set(`${ e.request.method } ${ url.pathname }${ url.search }`, { ...answer, url });
    } else {
      console.warn(`No recording for where ${ url.pathname }${ url.search } redirects to`); // eslint-disable-line no-console
    }
  }

  // Lists of cluster ids in a query (the cluster menu asks for the pinned clusters) keep only the kept
  // clusters, as the trimmed preferences make the replayed UI ask
  const keptClusterIds = (search) => (keepClusters.length ? search.replace(/,id=%22(c-[a-z0-9-]+)%22/g, (match, id) => (keepClusters.includes(id) ? match : '')) : search);

  // The install's id is in its settings and in the cluster agents' environment
  for (const { e, url } of latest.values()) {
    if (/management\.cattle\.io\.settings$/.test(url.pathname)) {
      try {
        const uuid = JSON.parse(e.response.content.text).data?.find((setting) => setting.id === 'install-uuid')?.value;

        if (uuid) {
          renames.push([uuid, ZERO_UUID]);
        }
      } catch {}
    }
  }

  // Namespaces that hold a VM: the only ones whose Secrets, ConfigMaps, Pods and ServiceAccounts we keep
  const vmNamespaces = new Set();

  for (const { e, url } of latest.values()) {
    if (/kubevirt\.io\.virtualmachines$/.test(url.pathname)) {
      try {
        JSON.parse(e.response.content.text).data?.forEach((vm) => vmNamespaces.add(vm.metadata?.namespace));
      } catch {}
    }
  }

  const entries = [];
  let trimmed = 0;

  for (const { e, url, mime } of latest.values()) {
    let text = e.response.content.text;

    if (mime === 'application/json') {
      try {
        let body = JSON.parse(text);

        if (body?.type === 'collection' && Array.isArray(body.data) && NAMESPACED_TRIM.includes(body.resourceType)) {
          const before = body.data.length;

          body.data = body.data.filter((item) => vmNamespaces.has(item.metadata?.namespace));
          trimmed += before - body.data.length;
          if (typeof body.count === 'number') {
            body.count = body.data.length;
          }
        }
        if (keepClusters.length && body?.type === 'collection' && Array.isArray(body.data) && CLUSTER_TRIM.includes(body.resourceType)) {
          const before = body.data.length;

          body.data = body.data.filter((item) => keepClusters.includes(item.id) || keepClusters.includes(item.status?.clusterName));
          trimmed += before - body.data.length;
          if (typeof body.count === 'number') {
            body.count = body.data.length;
          }
        }
        if (keepClusters.length && url.pathname === '/v1/namespaces' && Array.isArray(body?.data)) {
          const before = body.data.length;

          body.data = body.data.filter((ns) => keepRancherNamespace(ns.id));
          // steve's relationships of fleet-default and the like name every cluster's Fleet bundles
          body.data.forEach((ns) => delete ns.metadata?.relationships);
          trimmed += before - body.data.length;
          if (typeof body.count === 'number') {
            body.count = body.data.length;
          }
        }
        if (keepClusters.length && url.pathname === '/v1/counts' && Array.isArray(body?.data)) {
          body.data.forEach((count) => Object.values(count.counts || {}).forEach((type) => {
            Object.keys(type.namespaces || {}).filter((ns) => !keepRancherNamespace(ns)).forEach((ns) => delete type.namespaces[ns]);
          }));
        }
        body = scrubValue(body);
        text = JSON.stringify(body);
      } catch {
        text = scrubString(text);
      }
    } else {
      text = scrubString(text);
    }

    entries.push({
      pageref:         'page_1',
      startedDateTime: e.startedDateTime,
      time:            0,
      request:         {
        method: e.request.method, url: `${ BASE }${ scrubString(url.pathname + keptClusterIds(url.search)) }`, httpVersion: 'HTTP/1.1', headers: [], queryString: [], cookies: [], headersSize: -1, bodySize: -1
      },
      response: {
        status:      e.response.status,
        statusText:  e.response.statusText,
        httpVersion: 'HTTP/1.1',
        headers:     [{ name: 'content-type', value: mime }],
        cookies:     [],
        content:     {
          size: text.length, mimeType: mime, text
        },
        redirectURL: '',
        headersSize: -1,
        bodySize:    -1
      },
      cache:   {},
      timings: {
        send: 0, wait: 0, receive: 0
      }
    });
  }

  entries.sort((a, b) => compare(a.request.url, b.request.url) || compare(a.request.method, b.request.method));

  const fixture = {
    log: {
      version: '1.2',
      creator: { name: 'harvester-ui-extension scrub-har', version: '1' },
      pages:   [{
        id: 'page_1', title: LANDING, startedDateTime: entries[0]?.startedDateTime, pageTimings: {}
      }],
      entries
    }
  };
  const json = JSON.stringify(fixture, null, 1);

  // Last line of defence: what still looks sensitive, and where it is
  const LEAKS = {
    'recording host':     (text) => recordHost !== BASE && text.includes(new URL(recordHost).host),
    'backend address':    (text) => !!backend && text.toLowerCase().includes(backend.toLowerCase()),
    'private key':        (text) => /PRIVATE KEY-----(?![\\rn]{0,16}REDACTED)/.test(text),
    'IP address':         (text) => (text.match(IPV4) || []).some((ip) => !KEEP_IP.test(ip)),
    'rancher import URL': (text) => /\/v3\/import\/(?!REDACTED)[a-z0-9]{20,}/.test(text),
    'internal host':      (text) => /\b[a-z0-9-]+\.[a-z0-9.-]*(suse\.(com|de|cz|cloud)|ui\.rancher\.space)\b/i.test(text.replace(/registry\.suse\.com|www\.suse\.com|documentation\.suse\.com|scc\.suse\.com/g, '')),
    'rancher token':      (text) => /token-[a-z0-9]{5}:[a-z0-9]{40,}/.test(text),
    jwt:                  (text) => /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/.test(text),
    'session cookie':     (text) => /R_SESS/.test(text),
    'applied copy':       (text) => APPLIED_COPY.test(text),
    ...Object.fromEntries(checks.map((s, i) => [`checked value #${ i + 1 }`, (text) => text.includes(s)])),
  };
  const leaks = Object.entries(LEAKS).map(([name, test]) => {
    const where = entries.filter((e) => test(`${ e.request.url } ${ e.response.content.text }`)).map((e) => `${ e.request.method } ${ e.request.url.replace(BASE, '') }`);

    return where.length ? `${ name } (${ where.slice(0, 3).join(', ') })` : undefined;
  }).filter(Boolean);

  return {
    json,
    leaks,
    summary: `${ entries.length } responses, ${ (json.length / 1e6).toFixed(1) } MB, VM namespaces: ${ [...vmNamespaces].join(', ') }, ` +
      `${ trimmed } objects outside them dropped, ${ ipMap.size } IPs and ${ hostMap.size } host names rewritten`
  };
}
