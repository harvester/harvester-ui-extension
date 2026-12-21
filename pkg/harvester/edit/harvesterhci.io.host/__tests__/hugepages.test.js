import { mount } from '@vue/test-utils';
import HarvesterHugepages from '../HarvesterHugepages.vue';
import { LabeledInput } from '@components/Form/LabeledInput';

function mountOptions({ featureEnabled = true, hugepages = 0 } = {}) {
  return mount(HarvesterHugepages, {
    props: { node: {}, registerBeforeHook: jest.fn() },
    data:  () => ({
      spec: {
        static:      { hugepages },
        transparent: {
          defrag:       'madvise',
          enabled:      'always',
          shmemEnabled: 'never',
        },
      },
    }),
    global: {
      mocks: {
        t:      (key, args) => (args ? `${ key } ${ JSON.stringify(args) }` : key),
        $store: { getters: { 'harvester-common/getFeatureEnabled': () => featureEnabled } }
      }
    }
  });
}

function mockFetch(spec) {
  return {
    $store: {
      getters:  { currentProduct: { inStore: 'harvester' } },
      dispatch: jest.fn().mockResolvedValue({
        find() {
          return { spec };
        }
      })
    }
  };
}

describe('component: HarvesterHugepages', () => {
  it('static hugepages section should be hidden when feature is disabled', () => {
    const wrapper = mountOptions( { featureEnabled: false });

    expect(wrapper.findAll('h3')).toHaveLength(1);
  });

  it('static hugepages section should be visible when feature is enabled', () => {
    const wrapper = mountOptions();

    expect(wrapper.findAll('h3')).toHaveLength(2);
  });

  it('static hugepage reservation should default to zero if spec is empty', async() => {
    const hugepages = mockFetch({});

    await HarvesterHugepages.fetch.call(hugepages);
    expect(hugepages.spec.static.hugepages).toBe(0);
  });

  it('static hugepage reservation should default to zero if spec.static is empty', async() => {
    const hugepages = mockFetch({ static: {} });

    await HarvesterHugepages.fetch.call(hugepages);
    expect(hugepages.spec.static.hugepages).toBe(0);
  });

  it('static hugepage reservation should pick up value if specified', async() => {
    const hugepages = mockFetch({ static: { hugepages: 1024 } });

    await HarvesterHugepages.fetch.call(hugepages);
    expect(hugepages.spec.static.hugepages).toBe(1024);
  });

  it('static hugepages reserved total RAM should be 2x the number of hugepages in MiB', () => {
    const wrapper = mountOptions({ hugepages: 1024 });

    expect(wrapper.findComponent(LabeledInput).props().label).toBe('harvester.host.hugepages.static.hugepages {"total":"2048Mi"}');
  });
});
