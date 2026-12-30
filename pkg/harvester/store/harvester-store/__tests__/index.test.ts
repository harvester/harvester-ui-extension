import { HCI } from '../../../types';
import harvesterStore from '../index';

// The shell answers yes for every type here, so only the store's own check can keep a cluster off pagination
jest.mock('@shell/utils/pagination-utils', () => ({ __esModule: true, default: { isEnabled: () => true } }));

describe('harvester store', () => {
  it.each([
    [true, true],
    [false, false],
    [null, false],
  ])('should only page the VMs when the API is served from the SQL cache (%s), whatever the shell answers', (sqlCache, paged) => {
    const { paginationEnabled, servedFromSQLCache } = harvesterStore.specifics.getters as any;
    const rootGetters = { 'harvester-common/getFeatureEnabled': () => true };
    const state = { config: { namespace: 'harvester' }, servedFromSQLCache: sqlCache };
    const getters = { servedFromSQLCache: servedFromSQLCache(state) };

    expect(paginationEnabled(state, getters, {}, rootGetters)({ id: HCI.VM, context: 'any' })).toBe(paged);
    expect(paginationEnabled(state, getters, {}, rootGetters)(HCI.VMI)).toBe(true);
  });
});
