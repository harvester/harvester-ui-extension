import { nextTick } from 'vue';
import { createStore } from 'vuex';
import Feature from '@shell/models/management.cattle.io.feature';
import { MANAGEMENT } from '@shell/config/types';
import { CONFIGURABLE_TABLES, getters as featureGetters } from '@shell/store/features';
import { keepTableViewsOff, tableViewsOffFeature } from '../table-views';

const ctx = {
  getters: {}, rootGetters: {}, dispatch: jest.fn(), rootState: {}
};

function serverFeature(value) {
  return {
    id:       CONFIGURABLE_TABLES,
    type:     MANAGEMENT.FEATURE,
    metadata: { name: CONFIGURABLE_TABLES },
    spec:     { value },
    status:   {
      default: true, dynamic: true, lockedValue: null
    },
  };
}

// The shell's features/get, reading features from a management store that loads them the way the shell's does
function createTestStore() {
  return createStore({
    modules: {
      features:   { namespaced: true, getters: featureGetters },
      management: {
        namespaced: true,
        state:      () => ({ features: {} }),
        getters:    { byId: (state) => (type, id) => (type === MANAGEMENT.FEATURE ? state.features[id] : undefined) },
        mutations:  {
          // A change event, or a load of one resource: the object in the store takes every field of the new data
          load(state, data) {
            const existing = state.features[data.id];

            if (existing) {
              Object.keys(existing).forEach((key) => delete existing[key]);
              Object.assign(existing, data);
            } else {
              state.features[data.id] = new Feature(data, ctx);
            }
          },
          // A load of every feature from the server: new objects, and the ones the server doesn't have are gone
          loadAll(state, list) {
            state.features = Object.fromEntries(list.map((data) => [data.id, new Feature(data, ctx)]));
          },
        },
        actions: {
          load({ commit }, { data }) {
            commit('load', data);
          }
        },
      },
    },
  });
}

describe('tableViewsOffFeature', () => {
  it('should be the table views feature of the management store', () => {
    const feature = tableViewsOffFeature();

    expect(feature.type).toBe(MANAGEMENT.FEATURE);
    expect(feature.id).toBe(CONFIGURABLE_TABLES);
  });

  it('should be read as disabled by the shell', () => {
    const feature = new Feature(tableViewsOffFeature(), ctx);

    expect(feature.enabled).toBe(false);
  });
});

describe('keepTableViewsOff', () => {
  const tableViews = (store) => store.getters['features/get'](CONFIGURABLE_TABLES);

  it('should turn the table views off before the server\'s features load', () => {
    const store = createTestStore();

    expect(tableViews(store)).toBe(true);

    keepTableViewsOff(store);

    expect(tableViews(store)).toBe(false);
  });

  it('should turn them off again when the server has the feature on (Rancher 2.16+)', async() => {
    const store = createTestStore();

    keepTableViewsOff(store);

    store.commit('management/loadAll', [serverFeature(null)]);
    await nextTick();

    expect(tableViews(store)).toBe(false);
  });

  it('should turn them off again when the server has no such feature (Rancher before 2.16)', async() => {
    const store = createTestStore();

    keepTableViewsOff(store);

    store.commit('management/loadAll', []);
    await nextTick();

    expect(tableViews(store)).toBe(false);
  });

  it('should turn them off again when the server\'s feature is turned on', async() => {
    const store = createTestStore();

    store.commit('management/loadAll', [serverFeature(false)]);
    keepTableViewsOff(store);

    store.commit('management/load', serverFeature(true));
    await nextTick();

    expect(tableViews(store)).toBe(false);
  });

  it('should leave the server\'s feature as it is while it is off', () => {
    const store = createTestStore();

    store.commit('management/loadAll', [serverFeature(false)]);
    const dispatch = jest.spyOn(store, 'dispatch');

    keepTableViewsOff(store);

    expect(dispatch).not.toHaveBeenCalled();
    expect(tableViews(store)).toBe(false);
  });
});
