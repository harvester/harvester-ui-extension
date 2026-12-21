import { mount } from '@vue/test-utils';
import HarvesterHugepages from '../HarvesterHugepages.vue';
import LabelValue from '@shell/components/LabelValue';

function mountOptions({ featureEnabled = true, specStatic = null } = {}) {
  return mount(HarvesterHugepages, {
    props: { node: {} },
    data:  () => ({
      hugepages: {
        spec: {
          static:      specStatic,
          transparent: {
            defrag:       'madvise',
            enabled:      'always',
            shmemEnabled: 'never',
          },
        },
        status: {
          meminfo: {
            anonHugePages:  4429185024,
            hugePagesFree:  0,
            hugePagesRsvd:  0,
            hugePagesSurp:  0,
            hugePagesTotal: 0,
            hugepageSize:   2097152,
            shmemHugePages: 0,
          },
          transparent: {
            defrag:       'madvise',
            enabled:      'always',
            shmemEnabled: 'never',
          },
        },
      }
    }),
    global: {
      mocks: {
        t:      (key, args) => (args ? `${ key } ${ JSON.stringify(args) }` : key),
        $store: { getters: { 'harvester-common/getFeatureEnabled': () => featureEnabled } }
      }
    },
  });
}

describe('component: HarvesterHugepages', () => {
  it('meminfo sizes should be in kb', () => {
    const wrapper = mountOptions();

    expect(wrapper.findAllComponents(LabelValue)[0].props().value).toBe(wrapper.vm.hugepages.status.meminfo.anonHugePages / 1024);
    expect(wrapper.findAllComponents(LabelValue)[1].props().value).toBe(wrapper.vm.hugepages.status.meminfo.hugepageSize / 1024);
  });

  it('static hugepages section should be hidden when feature is disabled', () => {
    const wrapper = mountOptions( { featureEnabled: false });

    expect(wrapper.findAll('h3')).toHaveLength(1);
  });

  it('static hugepages section should be visible when feature is enabled', () => {
    const wrapper = mountOptions();

    expect(wrapper.findAll('h3')).toHaveLength(2);
  });

  it('static hugepages reservation should be 0 when unspecified', () => {
    const wrapper = mountOptions();

    expect(wrapper.findAllComponents(LabelValue)[9].props().value).toBe(0);
  });

  it('static hugepages reservation should show value when specified', () => {
    const wrapper = mountOptions({ specStatic: { hugepages: 1024 } });

    expect(wrapper.findAllComponents(LabelValue)[9].props().value).toBe(1024);
  });

  it('static hugepages reserved total RAM should be 2x the number of hugepages in MiB', () => {
    const wrapper = mountOptions({ specStatic: { hugepages: 1024 } });

    expect(wrapper.findAllComponents(LabelValue)[9].props().name).toBe('harvester.host.hugepages.static.hugepages {"total":"2048Mi"}');
  });
});
