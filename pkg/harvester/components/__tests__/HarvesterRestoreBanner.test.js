import { mount } from '@vue/test-utils';
import { createStore } from 'vuex';
import HarvesterRestoreBanner from '../HarvesterRestoreBanner.vue';
import { HCI } from '../../types';

function createRestore(name, status, spec = {}) {
  return {
    metadata: { namespace: 'default', name: `restore-${ name }` },
    spec:     {
      newVM: true, target: { name }, ...spec
    },
    status
  };
}

function mountBanner(restores, { schema = { id: HCI.RESTORE }, vms = {} } = {}) {
  const findAll = jest.fn();
  const store = createStore({
    getters: {
      'i18n/t':              () => (key) => key,
      'i18n/exists':         () => () => true,
      'harvester/schemaFor': () => () => schema,
      'harvester/all':       () => () => restores,
      'harvester/byId':      () => (type, id) => vms[id],
    },
    actions: { 'harvester/findAll': (_, payload) => findAll(payload) },
  });
  const wrapper = mount(HarvesterRestoreBanner, {
    global: {
      plugins: [store],
      stubs:   { HarvesterBackupProgressBar: true }
    }
  });

  return { wrapper, findAll };
}

describe('component: HarvesterRestoreBanner', () => {
  it('should show nothing without a restore in progress', () => {
    const { wrapper } = mountBanner([createRestore('vm1', { progress: 100, complete: true })]);

    expect(wrapper.find('[data-testid="restore-banner"]').exists()).toBe(false);
  });

  it('should show a banner with the progress of a restore that creates a new VM', () => {
    const { wrapper } = mountBanner([createRestore('vm1', { progress: 40 })]);

    const banners = wrapper.findAll('.banner');

    expect(banners).toHaveLength(1);
    expect(banners[0].classes()).toContain('info');
    expect(banners[0].attributes('role')).toBe('status');
    expect(banners[0].text()).toContain('harvester.restore.banner.restoring');
  });

  it('should keep the banner until the new VM is listed, even when the restore already has a target', () => {
    const restore = createRestore('vm1', { progress: 100, targetUID: 'uid-1' });

    expect(mountBanner([restore]).wrapper.findAll('.banner')).toHaveLength(1);
    expect(mountBanner([restore], { vms: { 'default/vm1': { id: 'default/vm1' } } }).wrapper.findAll('.banner')).toHaveLength(0);
  });

  it('should not show a restore that replaces an existing VM', () => {
    const { wrapper } = mountBanner([createRestore('vm1', { progress: 10 }, { newVM: false })]);

    expect(wrapper.find('.banner').exists()).toBe(false);
  });

  it('should show an error banner for a failed restore', () => {
    const { wrapper } = mountBanner([createRestore('vm1', {
      progress:   10,
      conditions: [{
        type: 'Progressing', status: 'False', reason: 'Error', message: 'boom'
      }]
    })]);

    expect(wrapper.find('.banner').classes()).toContain('error');
    expect(wrapper.find('.banner').attributes('role')).toBe('alert');
    expect(wrapper.find('.banner').text()).toContain('harvester.restore.banner.failed');
  });

  it('should load the restores into the store when the cluster has them', () => {
    const { findAll } = mountBanner([]);

    expect(findAll).toHaveBeenCalledWith({ type: HCI.RESTORE });
  });

  it('should not load the restores when the cluster has no such resource', () => {
    const { wrapper, findAll } = mountBanner([], { schema: null });

    expect(findAll).not.toHaveBeenCalled();
    expect(wrapper.find('.banner').exists()).toBe(false);
  });
});
