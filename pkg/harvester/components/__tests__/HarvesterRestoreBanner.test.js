import { mount, flushPromises } from '@vue/test-utils';
import { createStore } from 'vuex';
import HarvesterRestoreBanner from '../HarvesterRestoreBanner.vue';

function createRestore(name, status, spec = {}) {
  return {
    metadata: { namespace: 'default', name: `restore-${ name }` },
    spec:     {
      newVM: true, target: { name }, ...spec
    },
    status
  };
}

function mountBanner(data, { schema = { links: { collection: '/v1/restores' } } } = {}) {
  const dispatch = jest.fn().mockResolvedValue({ data });
  const store = createStore({
    getters: {
      'i18n/t':              () => (key) => key,
      'i18n/exists':         () => () => true,
      'harvester/schemaFor': () => () => schema,
      'harvester/byId':      () => () => undefined,
    },
    actions: { 'harvester/request': (_, payload) => dispatch(payload) },
  });
  const wrapper = mount(HarvesterRestoreBanner, {
    global: {
      plugins: [store],
      stubs:   { HarvesterBackupProgressBar: true }
    }
  });

  return { wrapper, dispatch };
}

describe('component: HarvesterRestoreBanner', () => {
  it('should show nothing without a restore in progress', async() => {
    const { wrapper } = mountBanner([createRestore('vm1', { progress: 100, complete: true })]);

    await flushPromises();

    expect(wrapper.find('[data-testid="restore-banner"]').exists()).toBe(false);
  });

  it('should show a banner with the progress of a restore that creates a new VM', async() => {
    const { wrapper } = mountBanner([createRestore('vm1', { progress: 40 })]);

    await flushPromises();

    const banners = wrapper.findAll('.banner');

    expect(banners).toHaveLength(1);
    expect(banners[0].classes()).toContain('info');
    expect(banners[0].attributes('role')).toBe('status');
    expect(banners[0].text()).toContain('harvester.restore.banner.restoring');
  });

  it('should show an error banner for a failed restore', async() => {
    const { wrapper } = mountBanner([createRestore('vm1', {
      progress:   10,
      conditions: [{
        type: 'Progressing', status: 'False', reason: 'Error', message: 'boom'
      }]
    })]);

    await flushPromises();

    expect(wrapper.find('.banner').classes()).toContain('error');
    expect(wrapper.find('.banner').attributes('role')).toBe('alert');
    expect(wrapper.find('.banner').text()).toContain('harvester.restore.banner.failed');
  });

  it('should not read the restores when the cluster has no such resource', async() => {
    const { wrapper, dispatch } = mountBanner([], { schema: null });

    await flushPromises();

    expect(dispatch).not.toHaveBeenCalled();
    expect(wrapper.find('.banner').exists()).toBe(false);
  });

  it('should keep reading while a restore runs, and stop when it is done', async() => {
    jest.useFakeTimers();

    const { dispatch } = mountBanner([createRestore('vm1', { progress: 40 })]);

    await flushPromises();
    expect(dispatch).toHaveBeenCalledTimes(1);

    dispatch.mockResolvedValue({ data: [createRestore('vm1', { progress: 100, complete: true })] });
    jest.advanceTimersByTime(5000);
    await flushPromises();
    expect(dispatch).toHaveBeenCalledTimes(2);

    jest.advanceTimersByTime(20000);
    await flushPromises();
    expect(dispatch).toHaveBeenCalledTimes(2);

    jest.useRealTimers();
  });

  it('should stop reading when it is unmounted', async() => {
    jest.useFakeTimers();

    const { wrapper, dispatch } = mountBanner([createRestore('vm1', { progress: 40 })]);

    await flushPromises();
    wrapper.unmount();
    jest.advanceTimersByTime(20000);
    await flushPromises();

    expect(dispatch).toHaveBeenCalledTimes(1);

    jest.useRealTimers();
  });
});
