/**
 * The specs run against whatever Harvester was recorded, so the values they check (which VM to open, how
 * many rows a list shows) come from the recording: `yarn e2e:record` saves them while it records, and
 * replays read them back from cypress/recordings/<mode>.json.
 */

export interface RecordedVm {
  namespace: string;
  name: string;
}

export interface RecordedVms {
  running: RecordedVm;
  stopped?: RecordedVm;
}

interface VmResource {
  metadata: { namespace: string, name: string };
  status?: { printableStatus?: string };
}

export function isRecording(): boolean {
  return Cypress.expose('recording') === true;
}

/**
 * `standalone` (Harvester's own UI) or `rancher` (the extension in Rancher)
 */
export function harvesterMode(): string {
  return Cypress.expose('harvesterMode');
}

/**
 * Where Harvester's API is: straight on a standalone Harvester, through the cluster proxy in Rancher
 */
export function harvesterApi(): string {
  return harvesterMode() === 'rancher' ? `/k8s/clusters/${ Cypress.expose('harvesterCluster') }/v1/harvester` : '/v1/harvester';
}

/**
 * While recording, `observe` the value on the live Harvester and save it under `key`. Otherwise return the
 * value that was saved
 */
export function recorded<T>(key: string, observe: () => Cypress.Chainable<T>): Cypress.Chainable<T> {
  if (isRecording()) {
    return observe().then((value: T) => {
      cy.task('saveRecordedValue', { key, value });

      return cy.wrap(value);
    });
  }

  return cy.readFile(`cypress/recordings/${ harvesterMode() }.json`).its(key);
}

/**
 * How many rows a list shows once the number stops changing: a live list can still be filling in when its
 * first rows appear. Only used while recording, so the fixed waits never slow a replay down
 */
export function settledRowCount<T extends { length: number }>(rows: () => Cypress.Chainable<T>): Cypress.Chainable<number> {
  const check = (last: number, stableFor: number): Cypress.Chainable<number> => {
    if (stableFor >= 3) {
      return cy.wrap(last);
    }

    // eslint-disable-next-line cypress/no-unnecessary-waiting
    return cy.wait(1000, { log: false }).then(() => rows().its('length').then((length: number) => check(length, length === last ? stableFor + 1 : 0)));
  };

  return rows().its('length').then((length: number) => check(length, 0));
}

/**
 * The VMs the specs open: a running one whose name is not part of another VM's name, and a stopped one
 */
export function recordedVms(): Cypress.Chainable<RecordedVms> {
  return recorded('vms', () => cy.request({
    url:     `${ harvesterApi() }/kubevirt.io.virtualmachines`,
    headers: { accept: 'application/json' }
  }).then(({ body }: { body: { data: VmResource[] } }) => {
    const vms = body.data
      .map((vm) => ({
        namespace: vm.metadata.namespace, name: vm.metadata.name, status: vm.status?.printableStatus
      }))
      .sort((a, b) => `${ a.namespace }/${ a.name }`.localeCompare(`${ b.namespace }/${ b.name }`));
    const pick = (status: string) => vms.find((vm) => vm.status === status && !vms.some((other) => other !== vm && other.name.includes(vm.name)));
    const running = pick('Running');
    const stopped = pick('Stopped');

    if (!running) {
      throw new Error('The Harvester being recorded needs a running VM');
    }

    return {
      running: { namespace: running.namespace, name: running.name },
      ...(stopped ? { stopped: { namespace: stopped.namespace, name: stopped.name } } : {})
    };
  }));
}

/**
 * Log in to the Harvester being recorded. Replays need no login
 */
export function loginToRecordedHarvester() {
  cy.session('recording', () => {
    // Rancher wants the CSRF cookie this sets back as a header on the login
    cy.request({ url: '/v3-public/authProviders', headers: { accept: 'application/json' } });
    cy.getCookie('CSRF').then((csrf) => cy.env(['password'], { log: false }).then(({ password }) => {
      // Not logged, and not failing on the status: a failed cy.request prints its body, password included
      cy.request({
        method:           'POST',
        url:              '/v3-public/localProviders/local?action=login',
        headers:          { 'x-api-csrf': csrf?.value },
        body:             {
          username:     Cypress.expose('username'),
          password,
          description:  'e2e recording',
          responseType: 'cookie'
        },
        log:              false,
        failOnStatusCode: false
      }).then(({ status }) => {
        if (status >= 300) {
          throw new Error(`Logging in to the Harvester being recorded failed with ${ status }`);
        }
      });
    }));
  });
}

export function logoutOfRecordedHarvester() {
  cy.getCookie('CSRF').then((csrf) => {
    cy.request({
      method:           'POST',
      url:              '/v3/tokens?action=logout',
      headers:          { 'x-api-csrf': csrf?.value },
      failOnStatusCode: false
    });
  });
}

const API_URL = /\/(v1|v3|k8s|api|apis)\//;

type TrackedWindow = Cypress.AUTWindow & { e2eRequestsInFlight?: number };

export function apiRequestsInFlight(win: Cypress.AUTWindow): number {
  return (win as TrackedWindow).e2eRequestsInFlight || 0;
}

/**
 * Count the page's API requests that haven't ended yet (recording only). Counted on the page itself, as
 * cy.intercept doesn't tell when a request failed or was aborted
 */
export function trackApiRequests(win: Cypress.AUTWindow) {
  const add = (n: number) => () => {
    (win as TrackedWindow).e2eRequestsInFlight = apiRequestsInFlight(win) + n;
  };
  const open = win.XMLHttpRequest.prototype.open as (...args: unknown[]) => void;
  const realFetch = win.fetch;

  win.XMLHttpRequest.prototype.open = function(this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
    if (API_URL.test(String(url))) {
      this.addEventListener('loadstart', add(1), { once: true });
      // After load, error, abort and timeout alike
      this.addEventListener('loadend', add(-1), { once: true });
    }

    return open.call(this, method, url, ...rest);
  };
  win.fetch = (...args: Parameters<typeof fetch>) => {
    const url = args[0] instanceof win.Request ? args[0].url : String(args[0]);

    if (!API_URL.test(url)) {
      return realFetch.apply(win, args);
    }
    add(1)();

    return realFetch.apply(win, args).finally(add(-1));
  };
}

/**
 * Wait until the page has made no API request for 3 s, or 30 s at most. A page asks for some things late
 * (tabs, secondary lists), after the test is done with it: a replay is fast enough to get there, so the
 * recording needs them too. Never fails the test
 */
export function waitForApiIdle() {
  const check = (quietFor: number, left: number): Cypress.Chainable<null> => {
    if (quietFor >= 3 || left <= 0) {
      return cy.wrap(null, { log: false });
    }

    // eslint-disable-next-line cypress/no-unnecessary-waiting
    return cy.wait(1000, { log: false })
      .then(() => cy.window({ log: false }))
      .then((win) => check(apiRequestsInFlight(win) > 0 ? 0 : quietFor + 1, left - 1));
  };

  check(0, 30);
}
