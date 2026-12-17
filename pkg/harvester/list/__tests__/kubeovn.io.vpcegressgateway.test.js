import { reactive } from 'vue';
import { mount, flushPromises } from '@vue/test-utils';
import fetchClient from '@shell/mixins/fetch.client';
import EgressGateways from '../kubeovn.io.vpcegressgateway.vue';

const rows = [{ id: 'default/gateway1' }];

const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

function mountList(enabled, { findAll = () => undefined, attrs = {}, hasSchema = true } = {}) {
  const flag = reactive({ enabled });
  const dispatch = jest.fn((action) => (action === 'harvester/findAll' ? findAll() : undefined));
  const wrapper = mount(EgressGateways, {
    props:  { schema: { id: 'kubeovn.io.vpcegressgateway' } },
    attrs,
    global: {
      mixins: [fetchClient],
      stubs:  {
        ResourceTable: {
          props:    ['schema', 'rows', 'loading', 'useQueryParamsForSimpleFiltering'],
          template: '<div class="table" :data-loading="loading" :data-rows="rows.length" :data-query="useQueryParamsForSimpleFiltering" />'
        },
        Banner:      { props: ['label'], template: '<div class="banner">{{ label }}<slot /></div>' },
        MessageLink: { template: '<span class="addon-link" />' },
      },
      mocks: {
        t:      (key) => key,
        $store: {
          getters: {
            'harvester-common/getFeatureEnabled': () => flag.enabled,
            currentProduct:                       { inStore: 'harvester' },
            'harvester/all':                      () => rows,
            'harvester/schemaFor':                () => (hasSchema ? { id: 'kubeovn.io.vpcegressgateway' } : undefined),
          },
          dispatch,
        },
      },
    },
  });

  return {
    wrapper, dispatch, flag
  };
}

describe('list: kubeovn.io.vpcegressgateway', () => {
  it('should fetch its own data, so the resource list leaves the loading to it', () => {
    expect(typeof EgressGateways.fetch).toBe('function');
  });

  it('should show the unsupported banner instead of the table while the feature is off', () => {
    const { wrapper } = mountList(false);

    expect(wrapper.find('.banner').text()).toBe('harvester.egressGateway.unsupported');
    expect(wrapper.find('.table').exists()).toBe(false);
  });

  it('should show the table without the banner while the feature is on', () => {
    const { wrapper } = mountList(true);

    expect(wrapper.find('.table').exists()).toBe(true);
    expect(wrapper.find('.banner').exists()).toBe(false);
  });

  it.each([[true], [false]])('should set Create to be available only when the feature is on (%s)', (enabled) => {
    const { dispatch } = mountList(enabled);

    expect(dispatch).toHaveBeenCalledWith('type-map/configureType', { match: 'kubeovn.io.vpcegressgateway', isCreatable: enabled });
  });

  it('should be loading until its own findAll resolves, without a loading passed in', async() => {
    let release;
    const findAll = () => new Promise((resolve) => {
      release = resolve;
    });
    const { wrapper } = mountList(true, { findAll });

    await flushPromises();
    expect(wrapper.find('.table').attributes('data-loading')).toBe('true');

    release();
    await settle();
    await flushPromises();
    expect(wrapper.find('.table').attributes('data-loading')).toBe('false');
  });

  it('should not be loading when the feature is off and nothing is fetched', async() => {
    const { dispatch } = mountList(false);

    await settle();
    expect(dispatch.mock.calls.filter(([action]) => action === 'harvester/findAll')).toHaveLength(0);
  });

  it('should read the rows from the store and keep the query filtering attribute of the resource list', () => {
    const { wrapper } = mountList(true, { attrs: { useQueryParamsForSimpleFiltering: true } });
    const table = wrapper.find('.table');

    expect(table.attributes('data-rows')).toBe('1');
    expect(table.attributes('data-query')).toBe('true');
  });

  it('should load the gateways while the feature is on', async() => {
    const { dispatch } = mountList(true);

    await settle();
    expect(dispatch.mock.calls.filter(([action]) => action === 'harvester/findAll')).toHaveLength(1);
  });

  it('should show the add-on banner instead of the table when the schema is missing, and not offer Create', async() => {
    const { wrapper, dispatch } = mountList(true, { hasSchema: false });

    await settle();
    expect(wrapper.find('.addon-link').exists()).toBe(true);
    expect(wrapper.find('.table').exists()).toBe(false);
    expect(dispatch.mock.calls.filter(([action]) => action === 'harvester/findAll')).toHaveLength(0);
    expect(dispatch).toHaveBeenCalledWith('type-map/configureType', { match: 'kubeovn.io.vpcegressgateway', isCreatable: false });
  });

  it('should show the unsupported banner, not the add-on banner, while the feature is off and the schema is missing', () => {
    const { wrapper } = mountList(false, { hasSchema: false });

    expect(wrapper.find('.banner').text()).toBe('harvester.egressGateway.unsupported');
    expect(wrapper.find('.addon-link').exists()).toBe(false);
  });

  it('should switch to the unsupported banner and turn Create off when the version turns out to be older', async() => {
    const { wrapper, dispatch, flag } = mountList(true);

    await settle();
    expect(wrapper.find('.table').exists()).toBe(true);

    flag.enabled = false;
    await flushPromises();

    expect(wrapper.find('.banner').text()).toBe('harvester.egressGateway.unsupported');
    expect(wrapper.find('.table').exists()).toBe(false);
    expect(dispatch).toHaveBeenLastCalledWith('type-map/configureType', { match: 'kubeovn.io.vpcegressgateway', isCreatable: false });
  });
});
