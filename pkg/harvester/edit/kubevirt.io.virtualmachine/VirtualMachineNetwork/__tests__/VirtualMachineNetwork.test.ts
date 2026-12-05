import { mount } from '@vue/test-utils';
import { _EDIT } from '@shell/config/query-params';
import VirtualMachineNetwork from '../index.vue';

describe('component: VirtualMachineNetwork', () => {
  const BANNER = '[data-testid="banner-live-network-change"]';
  const nad = (id) => ({
    id, metadata: { annotations: {} }, parseConfig: { type: 'bridge' }
  });
  const store = {
    getters: {
      'harvester-common/getFeatureEnabled': () => true,
      'harvester/all':                      () => [nad('default/vlan-100'), nad('default/vlan-200')],
      'i18n/t':                             jest.fn(),
    }
  };
  const nic = (name, networkName) => ({
    name, networkName, model: 'virtio', type: 'bridge'
  });

  it('should not show the live network change banner on the next NIC after a NIC is removed', async() => {
    const wrapper = mount(VirtualMachineNetwork, {
      props: {
        mode:                _EDIT,
        canLiveUpdateNADRef: true,
        value:               [nic('nic-a', 'default/vlan-100'), nic('nic-b', 'default/vlan-200')],
      },
      global: { mocks: { $store: store } },
    });

    expect(wrapper.find(BANNER).exists()).toBe(false);

    await wrapper.find('button.remove').trigger('click');
    await wrapper.setProps({ value: wrapper.emitted('update:value')?.[0]?.[0] });

    expect(wrapper.findAll('[data-testid="input-hen-name"]')).toHaveLength(1);
    expect(wrapper.find(BANNER).exists()).toBe(false);
  });

  it('should not reuse the name of a NIC that is being unplugged when a NIC is added', async() => {
    const vm = {
      spec: {
        template: {
          spec: {
            domain: {
              devices: {
                interfaces: [
                  {
                    name: 'nic-1', bridge: {}, state: 'absent'
                  },
                  { name: 'nic-2', bridge: {} },
                ]
              }
            }
          }
        }
      }
    };
    const wrapper = mount(VirtualMachineNetwork, {
      props: {
        mode:  _EDIT,
        vm,
        value: [nic('nic-2', 'default/vlan-200')],
      },
      global: { mocks: { $store: store } },
    });

    await wrapper.find('button.bg-primary').trigger('click');

    expect(wrapper.emitted('update:value')?.[0]?.[0]).toStrictEqual([
      expect.objectContaining({ name: 'nic-2' }),
      expect.objectContaining({ name: 'nic-3' }),
    ]);
  });

  describe('live NIC removal banner', () => {
    const UNPLUG_BANNER = '[data-testid="banner-live-unplug-nic"]';

    const mountWith = async(canLiveUnplugNicOnEdit, hotunpluggable) => {
      const vm = {
        canLiveUnplugNicOnEdit,
        actions:  { findHotunpluggableNics: {} },
        doAction: jest.fn().mockResolvedValue({ interfaces: hotunpluggable }),
      };
      const wrapper = mount(VirtualMachineNetwork, {
        props: {
          mode:  _EDIT,
          vm,
          value: [nic('nic-a', 'default/vlan-100'), nic('nic-b', 'default/vlan-200')],
        },
        global: { mocks: { $store: store, $fetchState: { pending: false } } },
      });

      await wrapper.vm.fetchHotunplugData();

      return wrapper;
    };

    const removeFirstNIC = async(wrapper) => {
      await wrapper.find('button.remove').trigger('click');
      await wrapper.setProps({ value: wrapper.emitted('update:value')?.[0]?.[0] });
    };

    it('should show the banner when a hot-unpluggable NIC is removed', async() => {
      const wrapper = await mountWith(true, ['nic-a', 'nic-b']);

      expect(wrapper.find(UNPLUG_BANNER).exists()).toBe(false);

      await removeFirstNIC(wrapper);

      expect(wrapper.find(UNPLUG_BANNER).exists()).toBe(true);
    });

    it('should not show the banner when the removed NIC cannot be hot-unplugged', async() => {
      const wrapper = await mountWith(true, ['nic-b']);

      await removeFirstNIC(wrapper);

      expect(wrapper.find(UNPLUG_BANNER).exists()).toBe(false);
    });

    it('should not show the banner when the VM cannot unplug NICs on edit', async() => {
      const wrapper = await mountWith(false, ['nic-a', 'nic-b']);

      await removeFirstNIC(wrapper);

      expect(wrapper.find(UNPLUG_BANNER).exists()).toBe(false);
    });
  });
});
