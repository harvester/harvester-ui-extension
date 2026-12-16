import { mount } from '@vue/test-utils';
import EgressGateways from '../kubeovn.io.vpcegressgateway.vue';

function mountList(featureEnabled, attrs = {}) {
  const dispatch = jest.fn();
  const wrapper = mount(EgressGateways, {
    props:  { schema: { id: 'kubeovn.io.vpcegressgateway' }, rows: [] },
    attrs,
    global: {
      stubs: {
        ResourceTable: { props: ['schema', 'rows', 'loading', 'useQueryParamsForSimpleFiltering'], template: '<div class="table" :data-loading="loading" :data-query="useQueryParamsForSimpleFiltering" />' },
        Banner:        { props: ['label'], template: '<div class="banner">{{ label }}</div>' },
      },
      mocks: {
        t:      (key) => key,
        $store: {
          getters: { 'harvester-common/getFeatureEnabled': () => featureEnabled },
          dispatch,
        },
      },
    },
  });

  return { wrapper, dispatch };
}

describe('list: kubeovn.io.vpcegressgateway', () => {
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

  it('should pass the loading and filtering attributes of the resource list to the table', () => {
    const { wrapper } = mountList(true, { loading: true, useQueryParamsForSimpleFiltering: true });
    const table = wrapper.find('.table');

    expect(table.attributes('data-loading')).toBe('true');
    expect(table.attributes('data-query')).toBe('true');
  });
});
