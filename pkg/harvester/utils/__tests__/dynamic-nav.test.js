import { registerFeatureSideNav } from '../dynamic-nav';

jest.useFakeTimers();

const TYPES = ['kubeovn.io.vpcegressgateway'];

const buildStore = ({ version, schemas = TYPES }) => {
  const state = { 'type-map': { basicTypes: { harvester: { [TYPES[0]]: true } } } };
  const getters = {
    'harvester/byId':                     () => (version ? { value: version } : undefined),
    'harvester/schemaFor':                (t) => (schemas.includes(t) ? {} : undefined),
    'harvester-common/getFeatureEnabled': (feature, v) => feature === 'vpcEgressGateway' && (!v || v === 'v1.10.0'),
    'prefs/get':                          () => [],
  };

  return {
    state,
    getters,
    commit: jest.fn(),
    watch:  (getter, callback) => callback(getter(state, getters)),
  };
};

const register = (store) => registerFeatureSideNav(store, 'harvester', {
  feature: 'vpcEgressGateway', navGroup: 'Gateways', types: TYPES
});

const shown = (store) => store.commit.mock.calls.filter(([name]) => name === 'type-map/basicType');

describe('registerFeatureSideNav', () => {
  it('should show the entries when the cluster version has the feature', () => {
    const store = buildStore({ version: 'v1.10.0' });

    register(store);

    expect(shown(store)).toStrictEqual([['type-map/basicType', {
      product: 'harvester', group: 'Gateways', types: TYPES
    }]]);
    expect(store.state['type-map'].basicTypes.harvester[TYPES[0]]).toBeUndefined();
  });

  it('should hide the entries when the cluster version is older', () => {
    const store = buildStore({ version: 'v1.9.1' });

    register(store);

    expect(shown(store)).toHaveLength(0);
    expect(store.state['type-map'].basicTypes.harvester[TYPES[0]]).toBeUndefined();
  });

  it('should hide the entries until the server version is known', () => {
    const store = buildStore({ version: undefined });

    register(store);

    expect(shown(store)).toHaveLength(0);
  });

  it('should hide the entries when the user cannot see the resource', () => {
    const store = buildStore({ version: 'v1.10.0', schemas: [] });

    register(store);

    expect(shown(store)).toHaveLength(0);
  });
});
