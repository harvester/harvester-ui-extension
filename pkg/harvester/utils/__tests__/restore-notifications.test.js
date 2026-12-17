import { nextTick } from 'vue';
import { createStore } from 'vuex';
import { NotificationLevel } from '@shell/types/notifications';
import * as notificationsStore from '@shell/store/notifications';
import { HCI } from '../../types';
import { syncResourceNotifications, registerResourceNotifications } from '../resource-notifications';
import { restoreNotification, restoreProgress } from '../restore-notifications';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const t = (key, args) => (args ? `${ key } ${ args.name }` : key);

function restore(name, status) {
  return {
    metadata: { namespace: 'default', name: `restore-${ name }` },
    spec:     { target: { name } },
    status
  };
}

const failed = {
  conditions: [{
    type: 'InProgress', status: 'False', reason: 'Error', message: 'boom'
  }]
};

describe('restoreNotification', () => {
  it('should show a restore that has no status yet as starting at 0%', () => {
    expect(restoreNotification(restore('vm1'), t, 'local')).toStrictEqual({
      id:       'restore/local/default/restore-vm1',
      level:    NotificationLevel.Task,
      title:    'harvester.restore.notification.title vm1',
      message:  'harvester.restore.progress.tooltip.starting',
      progress: 0
    });
  });

  it('should show the progress and the phase of a running restore', () => {
    const running = restore('vm1', {
      progress:   40,
      conditions: [{
        type: 'InProgress', status: 'True', message: 'Restoring volumes'
      }]
    });

    expect(restoreNotification(running, t, 'local')).toMatchObject({
      level: NotificationLevel.Task, message: 'Restoring volumes', progress: 40
    });
    expect(restoreNotification(restore('vm1', { progress: 40 }), t, 'local').message).toBe('harvester.restore.progress.tooltip.progress');
  });

  it('should not treat 100% as complete until the backend says so', () => {
    expect(restoreNotification(restore('vm1', { progress: 100 }), t, 'local').level).toBe(NotificationLevel.Task);
    expect(restoreNotification(restore('vm1', { progress: 100, complete: true }), t, 'local')).toMatchObject({
      level: NotificationLevel.Success, progress: 100, title: 'harvester.restore.notification.doneTitle vm1'
    });
  });

  it('should show the error of a failed restore', () => {
    expect(restoreNotification(restore('vm1', failed), t, 'local')).toMatchObject({
      level: NotificationLevel.Error, message: 'boom', title: 'harvester.restore.notification.failedTitle vm1'
    });
  });
});

describe('syncResourceNotifications for restores', () => {
  const shown = (restoreItem) => restoreNotification(restoreItem, t, 'local');

  it('should add a running restore that has no notification yet', () => {
    const actions = syncResourceNotifications(restoreProgress, [restore('vm1', { progress: 10 })], [], t, 'local');

    expect(actions.map((a) => a.type)).toStrictEqual(['add']);
  });

  it('should do nothing when the notification already shows the restore', () => {
    const running = restore('vm1', { progress: 10 });

    expect(syncResourceNotifications(restoreProgress, [running], [shown(running)], t, 'local')).toStrictEqual([]);
  });

  it('should ignore a restore that is already finished when it has no notification', () => {
    expect(syncResourceNotifications(restoreProgress, [restore('done', { complete: true }), restore('bad', failed)], [], t, 'local')).toStrictEqual([]);
  });

  it('should update the progress of a running restore', () => {
    const [action] = syncResourceNotifications(restoreProgress, [restore('vm1', { progress: 60 })], [shown(restore('vm1', { progress: 10 }))], t, 'local');

    expect(action).toStrictEqual({ type: 'update', notification: { id: 'restore/local/default/restore-vm1', progress: 60 } });
  });

  it('should replace the progress with the result when the restore finishes', () => {
    const progress = shown(restore('vm1', { progress: 90 }));

    expect(syncResourceNotifications(restoreProgress, [restore('vm1', { progress: 100, complete: true })], [progress], t, 'local')[0]).toMatchObject({ type: 'replace', notification: { level: NotificationLevel.Success } });
    expect(syncResourceNotifications(restoreProgress, [restore('vm1', { progress: 10, ...failed })], [progress], t, 'local')[0]).toMatchObject({ type: 'replace', notification: { level: NotificationLevel.Error, message: 'boom' } });
  });

  it('should leave a finished notification alone', () => {
    const doneRestore = restore('vm1', { progress: 100, complete: true });

    expect(syncResourceNotifications(restoreProgress, [doneRestore], [shown(doneRestore)], t, 'local')).toStrictEqual([]);
  });

  it('should keep the notifications of each cluster apart', () => {
    const running = restore('vm1', { progress: 10 });
    const other = restoreNotification(running, t, 'c-other');
    const [action] = syncResourceNotifications(restoreProgress, [running], [], t, 'c-1');

    expect(action.notification.id).toBe('restore/c-1/default/restore-vm1');
    expect(other.id).toBe('restore/c-other/default/restore-vm1');
  });

  it('should remove a progress notification whose restore is gone, and keep a finished one', () => {
    const progress = shown(restore('vm1', { progress: 10 }));
    const finished = shown(restore('vm2', { complete: true }));

    expect(syncResourceNotifications(restoreProgress, [], [progress, finished], t, 'local')).toStrictEqual([{ type: 'remove', id: progress.id }]);
  });
});

describe('registerResourceNotifications for restores', () => {
  function fakeStore({
    schema = true, haveAll = true, restores = [], notifications = [], clusterId = 'local', findAllError
  } = {}) {
    const getters = {
      clusterId,
      'harvester/schemaFor': () => schema,
      'harvester/haveAll':   () => haveAll,
      'harvester/all':       () => restores,
      'notifications/all':   notifications,
      'i18n/t':              t
    };
    const dispatch = jest.fn((action) => (action === 'harvester/findAll' && findAllError ? Promise.reject(findAllError) : Promise.resolve()));
    const store = {
      getters,
      dispatch,
      watch: jest.fn((getter, callback, opts) => {
        if (opts?.immediate) {
          callback(getter({}, getters));
        }
      })
    };

    return { store, dispatch };
  }

  it('should load the restores once their schema is available', async() => {
    const { store, dispatch } = fakeStore();

    registerResourceNotifications(store, restoreProgress);
    await flush();

    expect(dispatch).toHaveBeenCalledWith('harvester/findAll', { type: HCI.RESTORE });
  });

  it('should not load the restores on a cluster without that resource', async() => {
    const { store, dispatch } = fakeStore({ schema: false });

    registerResourceNotifications(store, restoreProgress);
    await flush();

    expect(dispatch).not.toHaveBeenCalledWith('harvester/findAll', expect.anything());
  });

  it('should add a notification for a restore that is running', async() => {
    const { store, dispatch } = fakeStore({ restores: [restore('vm1', { progress: 10 })] });

    registerResourceNotifications(store, restoreProgress);
    await flush();

    expect(dispatch).toHaveBeenCalledWith('notifications/add', expect.objectContaining({ id: 'restore/local/default/restore-vm1', progress: 10 }));
  });

  it('should replace a stale progress notification with the result', async() => {
    const stale = restoreNotification(restore('vm1', { progress: 50 }), t, 'local');
    const { store, dispatch } = fakeStore({ restores: [restore('vm1', { progress: 100, complete: true })], notifications: [stale] });

    registerResourceNotifications(store, restoreProgress);
    await flush();

    expect(dispatch).toHaveBeenCalledWith('notifications/remove', stale.id);
    expect(dispatch).toHaveBeenCalledWith('notifications/add', expect.objectContaining({ level: NotificationLevel.Success }));
  });

  it('should register only once for the same store', () => {
    const { store } = fakeStore();

    registerResourceNotifications(store, restoreProgress);
    registerResourceNotifications(store, restoreProgress);

    expect(store.watch).toHaveBeenCalledTimes(2);
  });

  it('should only touch the notifications of the current cluster', async() => {
    const otherCluster = restoreNotification(restore('vm9', { progress: 10 }), t, 'c-other');
    const { store, dispatch } = fakeStore({ restores: [], notifications: [otherCluster] });

    registerResourceNotifications(store, restoreProgress);
    await flush();

    expect(dispatch).not.toHaveBeenCalledWith('notifications/remove', otherCluster.id);
  });

  it('should do nothing until the cluster id is known', async() => {
    const { store, dispatch } = fakeStore({ clusterId: null, restores: [restore('vm1', { progress: 10 })] });

    registerResourceNotifications(store, restoreProgress);
    await flush();

    expect(dispatch).not.toHaveBeenCalledWith('notifications/add', expect.anything());
  });

  it('should tell the user when the restores cannot be loaded', async() => {
    const err = new Error('nope');
    const { store, dispatch } = fakeStore({ findAllError: err });

    registerResourceNotifications(store, restoreProgress);
    await flush();

    expect(dispatch).toHaveBeenCalledWith('growl/fromError', { title: 'harvester.restore.notification.loadFailed', err }, { root: true });
  });

  it('should do nothing before all the restores are loaded', async() => {
    const { store, dispatch } = fakeStore({ haveAll: false, restores: [restore('vm1', { progress: 10 })] });

    registerResourceNotifications(store, restoreProgress);
    await flush();

    expect(dispatch).not.toHaveBeenCalledWith('notifications/add', expect.anything());
  });
});

describe('registerResourceNotifications for restores with the real notification store', () => {
  function realStore(notifications = [], have = true, addDelay = 0) {
    const growl = jest.fn();
    const store = createStore({
      getters: { clusterId: () => 'local' },
      modules: {
        harvester: {
          namespaced: true,
          state:      { restores: [], have },
          getters:    {
            schemaFor: () => () => true,
            haveAll:   (state) => () => state.have,
            all:       (state) => () => state.restores,
          },
          mutations: {
            setRestores(state, restores) {
              state.restores = restores;
              state.have = true;
            }
          },
          actions: { findAll: () => Promise.resolve() }
        },
        notifications: {
          namespaced: true,
          state:      notificationsStore.state,
          getters:    notificationsStore.getters,
          mutations:  notificationsStore.mutations,
          actions:    {
            ...notificationsStore.actions,
            async add(context, notification) {
              if (addDelay) {
                await new Promise((resolve) => setTimeout(resolve, addDelay));
              }

              return notificationsStore.actions.add(context, notification);
            }
          }
        },
        growl: { namespaced: true, actions: { notification: (_, payload) => growl(payload) } },
        i18n:  { namespaced: true, getters: { t: () => t } }
      }
    });

    notifications.forEach((n) => store.commit('notifications/add', n));

    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    const finish = () => {
      const duplicates = consoleError.mock.calls.filter(([message]) => String(message).includes('same id'));

      consoleError.mockRestore();

      return duplicates;
    };

    return {
      store, growl, finish
    };
  }

  const shown = (store) => store.getters['notifications/all'].map(({ id, level, progress }) => ({
    id, level, progress
  }));
  const set = async(store, restores) => {
    store.commit('harvester/setRestores', restores);
    await nextTick();
    await flush();
  };

  it('should follow a restore from preparing to complete', async() => {
    const { store, growl, finish } = realStore();

    registerResourceNotifications(store, restoreProgress);
    await set(store, []);
    expect(shown(store)).toStrictEqual([]);

    await set(store, [restore('vm1')]);
    expect(shown(store)).toStrictEqual([{
      id: 'restore/local/default/restore-vm1', level: NotificationLevel.Task, progress: 0
    }]);

    await set(store, [restore('vm1', { progress: 40 })]);
    expect(shown(store)[0].progress).toBe(40);

    await set(store, [restore('vm1', { progress: 100 })]);
    expect(shown(store)[0].level).toBe(NotificationLevel.Task);
    expect(growl).not.toHaveBeenCalledWith(expect.objectContaining({ level: NotificationLevel.Success }));

    await set(store, [restore('vm1', { progress: 100, complete: true })]);
    expect(shown(store)).toStrictEqual([{
      id: 'restore/local/default/restore-vm1', level: NotificationLevel.Success, progress: 100
    }]);
    expect(growl).toHaveBeenCalledWith(expect.objectContaining({ level: NotificationLevel.Success }));
    expect(store.getters['notifications/unreadCount']).toBe(1);
    expect(finish()).toStrictEqual([]);
  });

  it('should report a restore that fails', async() => {
    const { store, growl, finish } = realStore();

    registerResourceNotifications(store, restoreProgress);
    await set(store, [restore('vm1', { progress: 10 })]);
    await set(store, [restore('vm1', { progress: 10, ...failed })]);

    expect(shown(store)[0].level).toBe(NotificationLevel.Error);
    expect(growl).toHaveBeenCalledWith(expect.objectContaining({ level: NotificationLevel.Error, message: 'boom' }));
    expect(finish()).toStrictEqual([]);
  });

  it('should keep one notification when the saved ones are loaded after the restore was added', async() => {
    const { store, finish } = realStore();

    registerResourceNotifications(store, restoreProgress);
    await set(store, [restore('vm1', { progress: 30 })]);

    store.commit('notifications/load', [restoreNotification(restore('vm1', { progress: 10 }), t, 'local')]);
    await nextTick();
    await flush();

    expect(shown(store)).toStrictEqual([{
      id: 'restore/local/default/restore-vm1', level: NotificationLevel.Task, progress: 30
    }]);
    expect(finish()).toStrictEqual([]);
  });

  it('should not add the same notification twice while the first add is still running', async() => {
    const { store, finish } = realStore([], true, 80);

    registerResourceNotifications(store, restoreProgress);
    store.commit('harvester/setRestores', [restore('vm1', { progress: 10 })]);
    await nextTick();
    store.commit('harvester/setRestores', [restore('vm1', { progress: 20 })]);
    await nextTick();
    store.commit('harvester/setRestores', [restore('vm1', { progress: 30 })]);
    await new Promise((resolve) => setTimeout(resolve, 400));

    expect(shown(store)).toStrictEqual([{
      id: 'restore/local/default/restore-vm1', level: NotificationLevel.Task, progress: 30
    }]);
    expect(finish()).toStrictEqual([]);
  });

  it('should leave the notifications of another cluster alone', async() => {
    const other = restoreNotification(restore('vm9', { progress: 10 }), t, 'c-other');
    const { store, finish } = realStore([other]);

    registerResourceNotifications(store, restoreProgress);
    await set(store, [restore('vm1', { progress: 10 })]);

    expect(shown(store).map(({ id }) => id).sort()).toStrictEqual([other.id, 'restore/local/default/restore-vm1'].sort());
    expect(finish()).toStrictEqual([]);
  });

  it('should not add a second notification after a page reload', async() => {
    const { store, finish } = realStore([restoreNotification(restore('vm1', { progress: 10 }), t, 'local')], false);

    registerResourceNotifications(store, restoreProgress);
    await set(store, [restore('vm1', { progress: 30 })]);

    expect(shown(store)).toStrictEqual([{
      id: 'restore/local/default/restore-vm1', level: NotificationLevel.Task, progress: 30
    }]);
    expect(finish()).toStrictEqual([]);
  });

  it('should settle a progress notification left over from before a reload', async() => {
    const { store, finish } = realStore([
      restoreNotification(restore('done', { progress: 50 }), t, 'local'),
      restoreNotification(restore('gone', { progress: 50 }), t, 'local')
    ], false);

    registerResourceNotifications(store, restoreProgress);
    await set(store, [restore('done', { progress: 100, complete: true })]);

    expect(shown(store).map(({ id, level }) => [id, level])).toStrictEqual([['restore/local/default/restore-done', NotificationLevel.Success]]);
    expect(finish()).toStrictEqual([]);
  });
});
