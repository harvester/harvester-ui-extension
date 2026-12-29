import { shallowMount } from '@vue/test-utils';
import { nextTick, reactive } from 'vue';
import { _CREATE } from '@shell/config/query-params';
import RadioGroup from '@components/Form/Radio/RadioGroup';
import { CSI_SECRETS } from '@pkg/harvester/config/harvester-map';
import DriverLonghornIOV2 from '../driver.longhorn.io_v2.vue';

const SECRET_PARAMETERS = {
  [CSI_SECRETS.CSI_PROVISIONER_SECRET_NAME]:       'my-secret',
  [CSI_SECRETS.CSI_PROVISIONER_SECRET_NAMESPACE]:  'default',
  [CSI_SECRETS.CSI_NODE_PUBLISH_SECRET_NAME]:      'my-secret',
  [CSI_SECRETS.CSI_NODE_PUBLISH_SECRET_NAMESPACE]: 'default',
  [CSI_SECRETS.CSI_NODE_STAGE_SECRET_NAME]:        'my-secret',
  [CSI_SECRETS.CSI_NODE_STAGE_SECRET_NAMESPACE]:   'default',
  [CSI_SECRETS.CSI_NODE_EXPAND_SECRET_NAME]:       'my-secret',
  [CSI_SECRETS.CSI_NODE_EXPAND_SECRET_NAMESPACE]:  'default',
};

const mountForm = (value = {}) => {
  const sc = reactive({ longhornV2VolumeEncryptionFeatureEnabled: true, ...value });
  const wrapper = shallowMount(DriverLonghornIOV2, {
    props:  {
      mode: _CREATE, realMode: _CREATE, value: sc
    },
    global: {
      mocks: {
        t:      (key) => key,
        $store: {
          getters: {
            currentProduct:  { inStore: 'harvester' },
            'harvester/all': () => [],
            'i18n/t':        (key) => key,
          }
        }
      }
    }
  });

  return { wrapper, sc };
};

const encryptionRadio = (wrapper) => wrapper.findAllComponents(RadioGroup)
  .find((radio) => radio.props('name') === 'volumeEncryption');

describe('component: DriverLonghornIOV2', () => {
  it('should let the user choose encryption when the feature flag is on', () => {
    const { wrapper } = mountForm({ longhornV2VolumeEncryptionFeatureEnabled: true });

    expect(encryptionRadio(wrapper).props('disabled')).toBe(false);
  });

  it('should grey out the encryption option when the feature flag is off', () => {
    const { wrapper } = mountForm({ longhornV2VolumeEncryptionFeatureEnabled: false });

    expect(encryptionRadio(wrapper).props('disabled')).toBe(true);
  });

  it('should set the encryption and all the secret parameters', async() => {
    const { wrapper, sc } = mountForm();

    encryptionRadio(wrapper).vm.$emit('update:value', 'true');
    await nextTick();
    wrapper.vm.secret = 'default/my-secret';

    expect(sc.parameters).toMatchObject({
      dataEngine: 'v2', encrypted: 'true', ...SECRET_PARAMETERS
    });
  });
});
