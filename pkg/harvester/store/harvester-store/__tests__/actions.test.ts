import {
  CONFIG_MAP, COUNT, NETWORK_ATTACHMENT, PVC, STORAGE_CLASS
} from '@shell/config/types';
import harvesterStore from '../index';
import harvesterActions from '../actions';
import harvesterMutations from '../mutations';
import { SERVER_FILTERED_COUNTS, filteredCountRequest } from '../getters';
import { HCI, DATA_VOLUME, VOLUME_SNAPSHOT } from '../../../types';
import { PRODUCT_NAME } from '../../../config/harvester';

const BASE = 'https://harvester/v1/harvester';

// Nav item -> resource type, like `configureType(..., { resource })` in config/harvester-cluster.js
const RESOURCE_MAP: Record<string, string> = {
  [HCI.BACKUP]:             HCI.BACKUP,
  [HCI.VM_SNAPSHOT]:        HCI.BACKUP,
  [HCI.SNAPSHOT]:           VOLUME_SNAPSHOT,
  [HCI.STORAGE]:            STORAGE_CLASS,
  [HCI.CLOUD_TEMPLATE]:     CONFIG_MAP,
  [HCI.NETWORK_ATTACHMENT]: NETWORK_ATTACHMENT,
  [HCI.VOLUME]:             PVC,
  [DATA_VOLUME]:            DATA_VOLUME,
};

const CLUSTER_SCOPED = [STORAGE_CLASS];

// List columns as Harvester v1.10's API lists them, the same with and without Steve's SQL cache
const COLUMNS: Record<string, any[]> = {
  [HCI.BACKUP]:    [{ name: 'Name', field: '$.metadata.fields[0]' }, { name: 'SOURCE_KIND', field: '$.metadata.fields[1]' }, { name: 'TYPE', field: '$.metadata.fields[3]' }],
  [STORAGE_CLASS]: [{ name: 'Name', field: '$.metadata.fields[0]' }, { name: 'Provisioner', field: '$.metadata.fields[1]' }],
};

const createSchemaFor = (columns: Record<string, any[]>) => (name: string) => {
  const id = RESOURCE_MAP[name];

  return id ? {
    id, attributes: { namespaced: !CLUSTER_SCOPED.includes(id), columns: columns[id] }, links: { collection: `${ BASE }/${ id }s` }
  } : null;
};

function createGetters({ counts = {}, sqlCache = false, columns = COLUMNS }: any = {}) {
  return {
    servedFromSQLCache: sqlCache,
    schemaFor:          createSchemaFor(columns),
    urlFor:             (type: string) => `${ BASE }/${ type }s`,
    all:                (type: string) => (type === COUNT ? [{ counts }] : []),
  };
}

function createRootGetters({
  isAllNamespaces = true, hideSystemResources = true, namespaces = { default: true, test: true }, clusterId = 'local'
}: any = {}) {
  return {
    isAllNamespaces,
    currentProduct: { hideSystemResources, inStore: PRODUCT_NAME },
    namespaces:     () => namespaces,
    clusterId,
  };
}

function createState() {
  return {
    filteredCounts: {}, filteredCountRequests: {}, filteredCountWatchers: [], rejectedFilteredCounts: {}, servedFromSQLCache: null as boolean | null
  };
}

/**
 * A minimal store context for the actions: `commit` runs the real mutations,
 * `request` resolves with `responses[url]` (or rejects for an Error).
 */
function createContext({ responses = {}, getters = createGetters(), rootGetters = createRootGetters() }: any = {}) {
  const state: any = createState();
  const commit = jest.fn((type: string, payload: any) => (harvesterMutations as any)[type](state, payload));
  const request = jest.fn(({ url }: any) => {
    const res = Object.entries(responses).find(([part]) => url.includes(part))?.[1];

    return res instanceof Error ? Promise.reject(res) : Promise.resolve(res || {});
  });
  const dispatch = jest.fn((action: string, payload: any) => {
    if (action === 'request') {
      return request(payload);
    }

    return (harvesterActions as any)[action](context, payload);
  });
  const context: any = {
    state, commit, dispatch, getters, rootGetters
  };

  return { context, state, request };
}

describe('harvester store: side navigation counts', () => {
  it('should have the state of the counts in the store', () => {
    expect((harvesterStore.specifics as any).state()).toMatchObject({
      filteredCounts: {}, filteredCountRequests: {}, filteredCountWatchers: [], rejectedFilteredCounts: {}, servedFromSQLCache: null
    });
  });

  it('should start the counts when the cluster is loaded, once it knows which API answers them', async() => {
    let detected: any;
    const dispatch = jest.fn((action: string) => {
      if (action === 'detectSQLCache') {
        return new Promise((resolve) => {
          detected = resolve;
        });
      }

      return Promise.resolve(action === 'management/findAll' ? [{ metadata: { name: 'local' } }] : { id: 'local' });
    });
    const context: any = {
      state:       {},
      commit:      jest.fn(),
      dispatch,
      getters:     { schemaFor: () => null, filterNamespace: () => [] },
      rootGetters: {
        'management/schemaFor':                () => null,
        'harvester-common/getFeatureEnabled': () => true,
        'prefs/get':                           () => ({}),
      },
      rootState: { managementReady: true },
    };

    const loaded = (harvesterActions as any).loadCluster(context, { id: 'local' });

    // Everything else has loaded by now
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(dispatch).toHaveBeenCalledWith('detectSQLCache', { clusterId: 'local' });
    expect(dispatch).not.toHaveBeenCalledWith('watchFilteredCounts', { clusterId: 'local' });

    detected();
    await loaded;

    expect(dispatch).toHaveBeenCalledWith('watchFilteredCounts', { clusterId: 'local' });
  });

  describe('filteredCountRequest', () => {
    it('should request the filtered list with a page size of 1', () => {
      const req = filteredCountRequest(createGetters(), createRootGetters({ hideSystemResources: false }), HCI.BACKUP);

      expect(req).toStrictEqual({ url: `${ BASE }/${ HCI.BACKUP }s?filter=spec.type!%3Dsnapshot&pagesize=1` });
    });

    it.each(Object.keys(SERVER_FILTERED_COUNTS))('should build a request for %s', (name) => {
      const url = filteredCountRequest(createGetters(), createRootGetters(), name)?.url || '';

      expect(url.startsWith(`${ BASE }/${ RESOURCE_MAP[name] }s?`)).toBe(true);
      expect(url).toContain('pagesize=1');
    });

    it('should only request the selected namespaces', () => {
      const req = filteredCountRequest(createGetters(), createRootGetters({ isAllNamespaces: false, namespaces: { a: true, b: true } }), HCI.VM_SNAPSHOT);

      expect(req?.url).toContain('projectsornamespaces=a%2Cb');
    });

    it('should leave out system namespaces with "All Namespaces" when system resources are hidden', () => {
      const req = filteredCountRequest(createGetters(), createRootGetters({ namespaces: { default: true } }), HCI.CLOUD_TEMPLATE);

      expect(req?.url).toContain('projectsornamespaces=default');
    });

    it('should not filter by namespace with "All Namespaces" when system resources are shown', () => {
      const req = filteredCountRequest(createGetters(), createRootGetters({ hideSystemResources: false }), HCI.SNAPSHOT);

      expect(req?.url).not.toContain('projectsornamespaces');
    });

    it.each([HCI.STORAGE, HCI.NETWORK_ATTACHMENT])('should ignore the namespace filter for %s', (name) => {
      const req = filteredCountRequest(createGetters(), createRootGetters({ isAllNamespaces: false, namespaces: { a: true } }), name);

      expect(req?.url).not.toContain('projectsornamespaces');
    });

    it('should not send a request for an empty namespace selection', () => {
      const req = filteredCountRequest(createGetters(), createRootGetters({ isAllNamespaces: false, namespaces: {} }), HCI.BACKUP);

      expect(req).toStrictEqual({ count: 0 });
    });

    it('should request the volumes without the temporary volumes of CDI', () => {
      const req = filteredCountRequest(createGetters(), createRootGetters({ hideSystemResources: false }), HCI.VOLUME);

      expect(req).toStrictEqual({ url: `${ BASE }/${ PVC }s?filter=metadata.ownerReferences.kind!%3DPersistentVolumeClaim&pagesize=1` });
    });

    it('should request the golden image volumes through the DataVolumes owned by a VM image, in the selected namespaces', () => {
      const req = filteredCountRequest(createGetters(), createRootGetters({ isAllNamespaces: false, namespaces: { a: true } }), DATA_VOLUME);

      expect(req).toStrictEqual({ url: `${ BASE }/${ DATA_VOLUME }s?filter=metadata.ownerReferences.kind%3DVirtualMachineImage&pagesize=1&projectsornamespaces=a` });
    });

    it('should not send a request for an unknown resource type', () => {
      expect(filteredCountRequest(createGetters(), createRootGetters(), 'unknown')).toBeNull();
    });

    it.each([
      [HCI.BACKUP, 'filter=spec.type!%3Dsnapshot'],
      [HCI.VM_SNAPSHOT, 'filter=spec.type%3Dsnapshot'],
      [HCI.STORAGE, 'filter=parameters.backingImage!%3D'],
      [HCI.CLOUD_TEMPLATE, 'labelSelector=harvesterhci.io%2Fcloud-init-template'],
      [HCI.NETWORK_ATTACHMENT, 'filter=metadata.generateName!%3Dstoragenetwork-'],
    ])('should keep the query of %s without the SQL cache, although the columns are listed as metadata.fields', (name, query) => {
      const req = filteredCountRequest(createGetters(), createRootGetters({ hideSystemResources: false }), name);

      expect(req).toStrictEqual({ url: `${ BASE }/${ RESOURCE_MAP[name] }s?${ query }&pagesize=1` });
    });

    it.each(Object.keys(SERVER_FILTERED_COUNTS))('should not send a request for %s while it is unknown whether the API is served from the SQL cache', (name) => {
      expect(filteredCountRequest(createGetters({ sqlCache: null }), createRootGetters(), name)).toBeNull();
    });

    describe('when Harvester\'s API is served from Steve\'s SQL cache', () => {
      const query = (name: string, getters = createGetters({ sqlCache: true }), rootGetters = createRootGetters({ hideSystemResources: false })) => {
        const url = filteredCountRequest(getters, rootGetters, name)?.url;

        return url ? Object.fromEntries(new URL(url).searchParams) : null;
      };

      it('should filter the VM backups and VM snapshots on the TYPE column', () => {
        expect(query(HCI.BACKUP)).toStrictEqual({ filter: 'metadata.fields[3]!=snapshot', pagesize: '1' });
        expect(query(HCI.VM_SNAPSHOT)).toStrictEqual({ filter: 'metadata.fields[3]=snapshot', pagesize: '1' });
      });

      it('should not send a request for the VM backups if their schema has no TYPE column', () => {
        const getters = createGetters({ sqlCache: true, columns: { ...COLUMNS, [HCI.BACKUP]: [{ name: 'Name', field: '$.metadata.fields[0]' }] } });

        expect(query(HCI.BACKUP, getters)).toBeNull();
      });

      it('should filter the cloud templates on their label, as labelSelector is ignored', () => {
        expect(query(HCI.CLOUD_TEMPLATE)).toStrictEqual({ filter: 'metadata.labels[harvesterhci.io/cloud-init-template]', pagesize: '1' });
      });

      it('should hide the storage network by its namespace and name prefix, not other networks with a similar name', () => {
        expect(query(HCI.NETWORK_ATTACHMENT)).toStrictEqual({ filter: 'id!~harvester-system/storagenetwork-', pagesize: '1' });
      });

      it('should filter the storage classes on an empty backing image', () => {
        expect(query(HCI.STORAGE)).toStrictEqual({ filter: 'parameters.backingImage=""', pagesize: '1' });
      });

      it.each([HCI.SNAPSHOT, HCI.VOLUME, DATA_VOLUME])('should keep the query of %s', (name) => {
        expect(query(name)).toStrictEqual(query(name, createGetters()));
      });

      it('should keep the namespace filter', () => {
        const rootGetters = createRootGetters({ isAllNamespaces: false, namespaces: { a: true, b: true } });

        expect(query(HCI.VM_SNAPSHOT, createGetters({ sqlCache: true }), rootGetters)).toStrictEqual({
          filter: 'metadata.fields[3]=snapshot', pagesize: '1', projectsornamespaces: 'a,b'
        });
      });
    });
  });

  describe('detectSQLCache', () => {
    // The settings of the cluster this user can read, filtered like each API does
    const settings = ['default-storage-class', 'server-flavor', 'server-version'];
    const answer = (visible: string[], matches: (name: string, value: string) => boolean) => jest.fn((_: string, { url }: any) => {
      const values = (new URL(url).searchParams.get('filter') || '').split(',').map((filter) => filter.replace('metadata.name=', ''));

      return Promise.resolve({ data: visible.filter((name) => values.some((value) => matches(name, value))).map((id) => ({ id })) });
    });
    const wholeValue = (name: string, value: string) => name === value;
    const partOfValue = (name: string, value: string) => name.includes(value);

    const detect = async(request: any, { before = null, rootGetters = createRootGetters() }: any = {}) => {
      const { context, state } = createContext({ rootGetters });

      state.servedFromSQLCache = before;
      context.dispatch = request;
      await harvesterActions.detectSQLCache(context, { clusterId: 'local' });

      return state.servedFromSQLCache;
    };

    it('should find the SQL cache when the API only matches the whole name', async() => {
      expect(await detect(answer(settings, wholeValue))).toBe(true);
    });

    it('should find no SQL cache when the API matches a part of the name', async() => {
      expect(await detect(answer(settings, partOfValue))).toBe(false);
    });

    it('should find no SQL cache when the API ignores the filter, like Harvester v1.3', async() => {
      expect(await detect(answer(settings, () => true))).toBe(false);
    });

    it('should not know when the user can\'t read the settings, as both APIs answer the same', async() => {
      expect(await detect(answer([], wholeValue), { before: true })).toBeNull();
      expect(await detect(answer([], partOfValue), { before: true })).toBeNull();
    });

    it('should not know when the request fails, whatever the answer of the previous cluster', async() => {
      expect(await detect(jest.fn(() => Promise.reject(new Error('500'))), { before: true })).toBeNull();
    });

    it('should send one request, for the settings', async() => {
      const request = answer(settings, wholeValue);

      await detect(request);

      expect(request.mock.calls).toStrictEqual([['request', { url: `${ BASE }/${ HCI.SETTING }s?filter=metadata.name%3Dserver-versio%2Cmetadata.name%3Ddefault-storage-class` }]]);
    });

    it('should ignore the answer of a cluster left while it was loading', async() => {
      expect(await detect(answer(settings, partOfValue), { before: true, rootGetters: createRootGetters({ clusterId: 'other' }) })).toBe(true);
    });
  });

  describe('fetchFilteredCounts', () => {
    it('should save the count of each response', async() => {
      const { context, state, request } = createContext({ responses: { 'spec.type!%3D': { count: 9 }, 'spec.type%3D': { count: 2 } } });

      await harvesterActions.fetchFilteredCounts(context as any, [HCI.BACKUP, HCI.VM_SNAPSHOT]);

      expect(request).toHaveBeenCalledTimes(2);
      expect(state.filteredCounts).toStrictEqual({ [HCI.BACKUP]: 9, [HCI.VM_SNAPSHOT]: 2 });
    });

    it('should request all nav items by default', async() => {
      const { context, state, request } = createContext();

      await harvesterActions.fetchFilteredCounts(context as any);

      expect(request).toHaveBeenCalledTimes(Object.keys(SERVER_FILTERED_COUNTS).length);
      expect(Object.keys(state.filteredCounts)).toStrictEqual(Object.keys(SERVER_FILTERED_COUNTS));
    });

    it('should save 0 when the response has no count, as Steve leaves it out when nothing matches', async() => {
      const { context, state } = createContext({ responses: { [STORAGE_CLASS]: { data: [] } } });

      await harvesterActions.fetchFilteredCounts(context as any, [HCI.STORAGE]);

      expect(state.filteredCounts).toStrictEqual({ [HCI.STORAGE]: 0 });
    });

    it('should save no count when the response has resources but no count, as Harvester v1.3 ignores the query', async() => {
      const { context, state } = createContext({ responses: { [STORAGE_CLASS]: { data: [{}, {}] } } });

      await harvesterActions.fetchFilteredCounts(context as any, [HCI.STORAGE]);

      expect(state.filteredCounts).toStrictEqual({ [HCI.STORAGE]: null });
    });

    it('should save no count when the request fails', async() => {
      const { context, state } = createContext({ responses: { [CONFIG_MAP]: new Error('500') } });

      await harvesterActions.fetchFilteredCounts(context as any, [HCI.CLOUD_TEMPLATE]);

      expect(state.filteredCounts).toStrictEqual({ [HCI.CLOUD_TEMPLATE]: null });
    });

    it('should save 0 without a request for an empty namespace selection', async() => {
      const { context, state, request } = createContext({ rootGetters: createRootGetters({ isAllNamespaces: false, namespaces: {} }) });

      await harvesterActions.fetchFilteredCounts(context as any, [HCI.BACKUP]);

      expect(request).not.toHaveBeenCalled();
      expect(state.filteredCounts).toStrictEqual({ [HCI.BACKUP]: 0 });
    });

    it('should ignore the response of an outdated request', async() => {
      const { context, state } = createContext();
      let resolveFirst: any;

      context.dispatch = jest.fn()
        .mockImplementationOnce(() => new Promise((resolve) => {
          resolveFirst = resolve;
        }))
        .mockImplementationOnce(() => Promise.resolve({ count: 5 }));

      const first = harvesterActions.fetchFilteredCounts(context as any, [HCI.BACKUP]);

      await harvesterActions.fetchFilteredCounts(context as any, [HCI.BACKUP]);
      resolveFirst({ count: 3 });
      await first;

      expect(state.filteredCounts).toStrictEqual({ [HCI.BACKUP]: 5 });
    });

    it('should ignore the response of a request of the previous cluster', async() => {
      const { context, state } = createContext();
      let resolveFirst: any;

      context.dispatch = jest.fn()
        .mockImplementationOnce(() => new Promise((resolve) => {
          resolveFirst = resolve;
        }))
        .mockImplementationOnce(() => Promise.resolve({ count: 5 }));

      const first = harvesterActions.fetchFilteredCounts(context as any, [HCI.BACKUP]);

      context.commit('resetFilteredCounts');
      await harvesterActions.fetchFilteredCounts(context as any, [HCI.BACKUP]);
      resolveFirst({ count: 3 });
      await first;

      expect(state.filteredCounts).toStrictEqual({ [HCI.BACKUP]: 5 });
    });

    describe('when the API rejects a query', () => {
      // Like a filter on a field that Steve's SQL cache doesn't index
      const unprocessable = () => Object.assign(new Error('422'), { _status: 422 });

      it('should not request that count again until the next cluster load', async() => {
        const { context, state, request } = createContext({ responses: { [STORAGE_CLASS]: unprocessable() } });

        await harvesterActions.fetchFilteredCounts(context as any, [HCI.STORAGE]);
        await harvesterActions.fetchFilteredCounts(context as any, [HCI.STORAGE]);

        expect(request).toHaveBeenCalledTimes(1);
        expect(state.filteredCounts).toStrictEqual({ [HCI.STORAGE]: null });

        context.commit('resetFilteredCounts');
        await harvesterActions.fetchFilteredCounts(context as any, [HCI.STORAGE]);

        expect(request).toHaveBeenCalledTimes(2);
      });

      it('should keep requesting the other counts', async() => {
        const { context, state, request } = createContext({ responses: { [STORAGE_CLASS]: unprocessable(), [CONFIG_MAP]: { count: 2 } } });

        await harvesterActions.fetchFilteredCounts(context as any, [HCI.STORAGE, HCI.CLOUD_TEMPLATE]);
        await harvesterActions.fetchFilteredCounts(context as any, [HCI.STORAGE, HCI.CLOUD_TEMPLATE]);

        expect(request).toHaveBeenCalledTimes(3);
        expect(state.filteredCounts).toStrictEqual({ [HCI.STORAGE]: null, [HCI.CLOUD_TEMPLATE]: 2 });
      });

      it('should request a count again after any other failure', async() => {
        const { context, request } = createContext({ responses: { [STORAGE_CLASS]: Object.assign(new Error('500'), { _status: 500 }) } });

        await harvesterActions.fetchFilteredCounts(context as any, [HCI.STORAGE]);
        await harvesterActions.fetchFilteredCounts(context as any, [HCI.STORAGE]);

        expect(request).toHaveBeenCalledTimes(2);
      });

      it('should ignore a rejection of a request of the previous cluster', async() => {
        const { context, state } = createContext();
        let rejectFirst: any;

        context.dispatch = jest.fn()
          .mockImplementationOnce(() => new Promise((resolve, reject) => {
            rejectFirst = reject;
          }))
          .mockImplementation(() => Promise.resolve({ count: 4 }));

        const first = harvesterActions.fetchFilteredCounts(context as any, [HCI.STORAGE]);

        context.commit('resetFilteredCounts');
        await harvesterActions.fetchFilteredCounts(context as any, [HCI.STORAGE]);
        rejectFirst(unprocessable());
        await first;
        await harvesterActions.fetchFilteredCounts(context as any, [HCI.STORAGE]);

        expect(context.dispatch).toHaveBeenCalledTimes(3);
        expect(state.filteredCounts).toStrictEqual({ [HCI.STORAGE]: 4 });
      });
    });
  });

  describe('watchFilteredCounts', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    /**
     * Runs `watchFilteredCounts` with a fake `store.watch`, which records the
     * watch callbacks by the value of their getter.
     */
    function watch(contextArgs: any = {}) {
      const { context, state, request } = createContext(contextArgs);
      const watchers: { getter: () => any, cb: () => void }[] = [];
      const unwatch = jest.fn();
      const store = {
        watch: jest.fn((getter: () => any, cb: () => void) => {
          watchers.push({ getter, cb });

          return unwatch;
        })
      };
      const done = harvesterActions.watchFilteredCounts.call(store, context, { clusterId: 'local' });

      return {
        context, state, request, watchers, unwatch, done
      };
    }

    it('should request all counts right away', async() => {
      const { request, done } = watch();

      await done;

      expect(request).toHaveBeenCalledTimes(Object.keys(SERVER_FILTERED_COUNTS).length);
    });

    it('should watch the counts endpoint per resource type, and the namespace filter', async() => {
      const { watchers, done } = watch({ getters: createGetters({ counts: { [STORAGE_CLASS]: { summary: { count: 4 } } } }) });

      await done;

      // VirtualMachineBackup, VolumeSnapshot, StorageClass, ConfigMap, NAD, PVC, DataVolume + the namespace filter
      expect(watchers).toHaveLength(8);
      expect(watchers.map(({ getter }) => getter())).toContain(JSON.stringify({ summary: { count: 4 } }));
    });

    it('should request the counts of a resource type again, once, when its numbers change', async() => {
      const { watchers, request, done } = watch();

      await done;
      request.mockClear();

      // The first watcher is the one of VirtualMachineBackup, the type of the first nav items
      const backupWatcher = watchers[0];

      backupWatcher.cb();
      backupWatcher.cb();
      jest.advanceTimersByTime(1000);
      await Promise.resolve();

      // VM backups and VM snapshots, both VirtualMachineBackup resources
      expect(request).toHaveBeenCalledTimes(2);
    });

    it('should request the namespaced counts again when the namespace filter changes', async() => {
      const { watchers, request, done } = watch();

      await done;
      request.mockClear();
      watchers[watchers.length - 1].cb();
      await Promise.resolve();

      const urls = request.mock.calls.map(([{ url }]: any) => url);

      expect(urls).toHaveLength(6);
      expect(urls.some((url: string) => url.includes(STORAGE_CLASS) || url.includes(NETWORK_ATTACHMENT))).toBe(false);
    });

    it('should not request anything once another cluster is shown', async() => {
      const rootGetters = createRootGetters();
      const { watchers, request, done } = watch({ rootGetters });

      await done;
      request.mockClear();
      rootGetters.clusterId = 'c-other';
      watchers[watchers.length - 1].cb();
      await Promise.resolve();

      expect(request).not.toHaveBeenCalled();
    });

    it('should not request anything once another product is shown', async() => {
      const rootGetters = createRootGetters();
      const { watchers, request, done } = watch({ rootGetters });

      await done;
      request.mockClear();
      rootGetters.currentProduct = { inStore: 'cluster' };
      watchers[watchers.length - 1].cb();
      await Promise.resolve();

      expect(request).not.toHaveBeenCalled();
    });

    it('should not request anything for a change seen just before the watchers were stopped', async() => {
      const { context, watchers, request, done } = watch();

      await done;
      request.mockClear();
      watchers[0].cb();
      await harvesterActions.watchFilteredCounts.call({ watch: jest.fn(() => jest.fn()) }, context, { clusterId: 'local' });
      request.mockClear();
      jest.advanceTimersByTime(1000);
      await Promise.resolve();

      expect(request).not.toHaveBeenCalled();
    });

    it('should cope with the store module being unregistered when logging out', async() => {
      const getters: any = createGetters();
      const { watchers, done } = watch({ getters });

      await done;
      delete getters.all;

      expect(watchers[0].getter()).toBe('null');
    });

    it('should keep the watchers when a cluster left while it was loading finishes loading', async() => {
      const { context, unwatch, request, done } = watch();

      await done;
      request.mockClear();

      const store = { watch: jest.fn() };

      await harvesterActions.watchFilteredCounts.call(store, context, { clusterId: 'c-left' });

      expect(store.watch).not.toHaveBeenCalled();
      expect(unwatch).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
    });

    it('should stop the watchers of the previous cluster', async() => {
      const { context, unwatch, done } = watch();

      await done;
      await harvesterActions.watchFilteredCounts.call({ watch: jest.fn(() => jest.fn()) }, context, { clusterId: 'local' });

      expect(unwatch).toHaveBeenCalledTimes(8);
    });
  });
});
