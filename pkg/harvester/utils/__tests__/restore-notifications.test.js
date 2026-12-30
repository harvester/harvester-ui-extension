import { nextTick } from 'vue';
import { createStore } from 'vuex';
import { NotificationLevel } from '@shell/types/notifications';
import * as notificationsStore from '@shell/store/notifications';
import { HCI } from '../../types';
import { registerRestoreNotifications, restoreNotification, syncRestoreNotifications } from '../restore-notifications';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const t = (key, args) => (args ? `${ key } ${ Object.values(args).join(' ') }` : key);

function restore(name, status) {
  return {
    metadata:   { namespace: 'default', name: `restore-${ name }` },
    spec:       { target: { name } },
    isComplete: !!status?.complete,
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
      data:     { name: 'vm1', cluster: 'local' },
      level:    NotificationLevel.Task,
      title:    'harvester.restore.notification.title',
      message:  'harvester.restore.notification.message vm1 harvester.restore.progress.tooltip.starting',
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
      level: NotificationLevel.Task, message: 'harvester.restore.notification.message vm1 Restoring volumes', progress: 40
    });
    expect(restoreNotification(restore('vm1', { progress: 40 }), t, 'local').message).toBe('harvester.restore.notification.message vm1 harvester.restore.progress.tooltip.progress');
  });

  it('should not treat 100% as complete until the backend says so', () => {
    expect(restoreNotification(restore('vm1', { progress: 100 }), t, 'local').level).toBe(NotificationLevel.Task);
    expect(restoreNotification(restore('vm1', { progress: 100, complete: true }), t, 'local')).toMatchObject({
      level: NotificationLevel.Success, progress: 100, title: 'harvester.restore.notification.doneTitle', message: 'harvester.restore.notification.doneMessage vm1'
    });
  });

  it('should show the error of a failed restore', () => {
    expect(restoreNotification(restore('vm1', failed), t, 'local')).toMatchObject({
      level: NotificationLevel.Error, message: 'harvester.restore.notification.failedMessage vm1 boom', title: 'harvester.restore.notification.failedTitle'
    });
  });
});

describe('syncRestoreNotifications', () => {
  const shown = (restoreItem) => restoreNotification(restoreItem, t, 'local');

  it('should add a running restore that has no notification yet', () => {
    const actions = syncRestoreNotifications([restore('vm1', { progress: 10 })], [], t, 'local');

    expect(actions.map((a) => a.type)).toStrictEqual(['add']);
  });

  it('should do nothing when the notification already shows the restore', () => {
    const running = restore('vm1', { progress: 10 });

    expect(syncRestoreNotifications([running], [shown(running)], t, 'local')).toStrictEqual([]);
  });

  it('should ignore a restore that is already finished when it has no notification', () => {
    expect(syncRestoreNotifications([restore('done', { complete: true }), restore('bad', failed)], [], t, 'local')).toStrictEqual([]);
  });

  it('should update the progress of a running restore', () => {
    const [action] = syncRestoreNotifications([restore('vm1', { progress: 60 })], [shown(restore('vm1', { progress: 10 }))], t, 'local');

    expect(action).toStrictEqual({ type: 'update', notification: { id: 'restore/local/default/restore-vm1', progress: 60 } });
  });

  it('should settle the progress with the result when the restore finishes', () => {
    const progress = shown(restore('vm1', { progress: 90 }));

    expect(syncRestoreNotifications([restore('vm1', { progress: 100, complete: true })], [progress], t, 'local')[0]).toMatchObject({ type: 'settle', notification: { level: NotificationLevel.Success } });
    expect(syncRestoreNotifications([restore('vm1', { progress: 10, ...failed })], [progress], t, 'local')[0]).toMatchObject({ type: 'settle', notification: { level: NotificationLevel.Error, message: 'harvester.restore.notification.failedMessage vm1 boom' } });
  });

  it('should leave a finished notification alone', () => {
    const doneRestore = restore('vm1', { progress: 100, complete: true });

    expect(syncRestoreNotifications([doneRestore], [shown(doneRestore)], t, 'local')).toStrictEqual([]);
  });

  it('should leave a failed notification alone while the restore stays failed', () => {
    const failedRestore = restore('vm1', { progress: 10, ...failed });

    expect(syncRestoreNotifications([failedRestore], [shown(failedRestore)], t, 'local')).toStrictEqual([]);
  });

  it('should settle a failed notification with the result when a retried restore completes', () => {
    const error = shown(restore('vm1', { progress: 10, ...failed }));
    const [action] = syncRestoreNotifications([restore('vm1', { progress: 100, complete: true })], [error], t, 'local');

    expect(action).toMatchObject({ type: 'settle', notification: { level: NotificationLevel.Success, progress: 100 } });
  });

  it('should turn a failed notification back into progress when the restore is retried', () => {
    const error = shown(restore('vm1', { progress: 10, ...failed }));
    const [action] = syncRestoreNotifications([restore('vm1', { progress: 20 })], [error], t, 'local');

    expect(action).toMatchObject({ type: 'update', notification: { level: NotificationLevel.Task, progress: 20 } });
  });

  it('should keep the notifications of each cluster apart', () => {
    const running = restore('vm1', { progress: 10 });
    const other = restoreNotification(running, t, 'c-other');
    const [action] = syncRestoreNotifications([running], [], t, 'c-1');

    expect(action.notification.id).toBe('restore/c-1/default/restore-vm1');
    expect(other.id).toBe('restore/c-other/default/restore-vm1');
  });

  it('should remove a progress notification whose restore is gone, and keep a finished one', () => {
    const progress = shown(restore('vm1', { progress: 10 }));
    const finished = shown(restore('vm2', { complete: true }));

    expect(syncRestoreNotifications([], [progress, finished], t, 'local')).toStrictEqual([{ type: 'remove', id: progress.id }]);
  });
});

describe('registerRestoreNotifications', () => {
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

    registerRestoreNotifications(store);
    await flush();

    expect(dispatch).toHaveBeenCalledWith('harvester/findAll', { type: HCI.RESTORE });
  });

  it('should load the restores when their schema shows up after the start', async() => {
    const { store, dispatch } = fakeStore({ schema: false });

    registerRestoreNotifications(store);
    await flush();

    expect(dispatch).not.toHaveBeenCalledWith('harvester/findAll', expect.anything());

    const onSchema = store.watch.mock.calls[0][1];

    onSchema(false);
    onSchema(true);
    await flush();

    expect(dispatch.mock.calls.filter(([action]) => action === 'harvester/findAll')).toStrictEqual([['harvester/findAll', { type: HCI.RESTORE }]]);
  });

  it('should still apply a change that arrives while a store call fails', async() => {
    const restores = [restore('vm1', { progress: 10 })];
    const { store, dispatch } = fakeStore({ restores });
    const callbacks = [];

    jest.spyOn(store, 'watch').mockImplementation((getter, callback) => callbacks.push(callback));
    dispatch.mockImplementationOnce(() => Promise.reject(new Error('boom')));

    registerRestoreNotifications(store);

    const syncNow = callbacks[1];

    const failing = syncNow();

    restores.push(restore('vm2', { progress: 10 }));

    const following = syncNow();

    await failing;
    await following;

    expect(dispatch).toHaveBeenCalledWith(
      'growl/fromError',
      { title: 'harvester.restore.notification.syncFailed', err: new Error('boom') },
      { root: true }
    );

    const added = dispatch.mock.calls.filter(([action]) => action === 'notifications/add').map(([, notification]) => notification.message);

    expect(added).toHaveLength(3);
    expect(added.some((message) => message.includes('vm2'))).toBe(true);
  });

  it('should not load the restores on a cluster without that resource', async() => {
    const { store, dispatch } = fakeStore({ schema: false });

    registerRestoreNotifications(store);
    await flush();

    expect(dispatch).not.toHaveBeenCalledWith('harvester/findAll', expect.anything());
  });

  it('should add a notification for a restore that is running', async() => {
    const { store, dispatch } = fakeStore({ restores: [restore('vm1', { progress: 10 })] });

    registerRestoreNotifications(store);
    await flush();

    expect(dispatch).toHaveBeenCalledWith('notifications/add', expect.objectContaining({ id: 'restore/local/default/restore-vm1', progress: 10 }));
  });

  it('should settle a stale progress notification with the result', async() => {
    const stale = restoreNotification(restore('vm1', { progress: 50 }), t, 'local');
    const { store, dispatch } = fakeStore({ restores: [restore('vm1', { progress: 100, complete: true })], notifications: [stale] });

    registerRestoreNotifications(store);
    await flush();

    expect(dispatch).not.toHaveBeenCalledWith('notifications/remove', stale.id);
    expect(dispatch).toHaveBeenCalledWith('notifications/update', expect.objectContaining({
      id: stale.id, level: NotificationLevel.Success, read: false
    }));
    expect(dispatch).toHaveBeenCalledWith('growl/notification', expect.objectContaining({ level: NotificationLevel.Success }), { root: true });
  });

  it('should only touch the notifications of the current cluster', async() => {
    const otherCluster = restoreNotification(restore('vm9', { progress: 10 }), t, 'c-other');
    const { store, dispatch } = fakeStore({ restores: [], notifications: [otherCluster] });

    registerRestoreNotifications(store);
    await flush();

    expect(dispatch).not.toHaveBeenCalledWith('notifications/remove', otherCluster.id);
  });

  it('should do nothing until the cluster id is known', async() => {
    const { store, dispatch } = fakeStore({ clusterId: null, restores: [restore('vm1', { progress: 10 })] });

    registerRestoreNotifications(store);
    await flush();

    expect(dispatch).not.toHaveBeenCalledWith('notifications/add', expect.anything());
  });

  it('should tell the user when the restores cannot be loaded', async() => {
    const err = new Error('nope');
    const { store, dispatch } = fakeStore({ findAllError: err });

    registerRestoreNotifications(store);
    await flush();

    expect(dispatch).toHaveBeenCalledWith('growl/fromError', { title: 'harvester.restore.notification.loadFailed', err }, { root: true });
  });

  it('should not fail while the harvester store is not registered yet', async() => {
    const getters = { clusterId: 'local', 'notifications/all': [] };
    const dispatch = jest.fn(() => Promise.resolve());
    const store = {
      getters,
      dispatch,
      watch: jest.fn((getter, callback, opts) => {
        if (opts?.immediate) {
          callback(getter({}, getters));
        }
      })
    };

    expect(() => registerRestoreNotifications(store)).not.toThrow();
    await flush();

    expect(dispatch).not.toHaveBeenCalled();
  });

  it('should do nothing before all the restores are loaded', async() => {
    const { store, dispatch } = fakeStore({ haveAll: false, restores: [restore('vm1', { progress: 10 })] });

    registerRestoreNotifications(store);
    await flush();

    expect(dispatch).not.toHaveBeenCalledWith('notifications/add', expect.anything());
  });
});

describe('registerRestoreNotifications with the real notification store', () => {
  function realStore(notifications = [], have = true, addDelay = 0) {
    const growl = jest.fn();
    const store = createStore({
      state:     { cluster: 'local' },
      getters:   { clusterId: (state) => state.cluster },
      mutations: {
        setCluster(state, cluster) {
          state.cluster = cluster;
        }
      },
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
            },
            reset(state) {
              state.restores = [];
              state.have = false;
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

    registerRestoreNotifications(store);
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

    registerRestoreNotifications(store);
    await set(store, [restore('vm1', { progress: 10 })]);
    await set(store, [restore('vm1', { progress: 10, ...failed })]);

    expect(shown(store)[0].level).toBe(NotificationLevel.Error);
    expect(growl).toHaveBeenCalledWith(expect.objectContaining({ level: NotificationLevel.Error, message: 'harvester.restore.notification.failedMessage vm1 boom' }));
    expect(finish()).toStrictEqual([]);
  });

  it('should settle a failed restore that is retried and completes', async() => {
    const { store, finish } = realStore();

    registerRestoreNotifications(store);
    await set(store, [restore('vm1', { progress: 10 })]);
    await set(store, [restore('vm1', { progress: 10, ...failed })]);
    expect(shown(store)[0].level).toBe(NotificationLevel.Error);

    await set(store, [restore('vm1', { progress: 30 })]);
    expect(shown(store)[0]).toMatchObject({ level: NotificationLevel.Task, progress: 30 });

    await set(store, [restore('vm1', { progress: 100, complete: true })]);
    expect(shown(store)).toStrictEqual([{
      id: 'restore/local/default/restore-vm1', level: NotificationLevel.Success, progress: 100
    }]);
    expect(finish()).toStrictEqual([]);
  });

  it('should settle a finished restore in place, unread, without removing its notification', async() => {
    const { store, growl, finish } = realStore();

    registerRestoreNotifications(store);
    await set(store, [restore('vm1', { progress: 10 }), restore('vm2', { progress: 10 })]);

    const before = store.getters['notifications/all'].map(({ id }) => id);
    const second = 'restore/local/default/restore-vm1';

    await store.dispatch('notifications/markRead', second);
    await set(store, [restore('vm1', { progress: 100, complete: true }), restore('vm2', { progress: 10 })]);

    const settled = store.getters['notifications/all'];

    expect(settled.map(({ id }) => id)).toStrictEqual(before);
    expect(settled.find(({ id }) => id === second)).toMatchObject({
      level: NotificationLevel.Success, read: false, progress: 100
    });
    expect(growl).toHaveBeenCalledWith(expect.objectContaining({ id: second, level: NotificationLevel.Success }));
    expect(finish()).toStrictEqual([]);
  });

  it('should clear the progress of a notification that settles as failed', async() => {
    const { store, finish } = realStore();

    registerRestoreNotifications(store);
    await set(store, [restore('vm1', { progress: 40 })]);
    await set(store, [restore('vm1', { progress: 40, ...failed })]);

    const [notification] = store.getters['notifications/all'];

    expect(notification).toMatchObject({ level: NotificationLevel.Error, message: 'harvester.restore.notification.failedMessage vm1 boom' });
    expect(notification.progress).toBeUndefined();
    expect(finish()).toStrictEqual([]);
  });

  it('should settle a failed restore that goes straight to complete', async() => {
    const { store, finish } = realStore();

    registerRestoreNotifications(store);
    await set(store, [restore('vm1', { progress: 10 })]);
    await set(store, [restore('vm1', { progress: 10, ...failed })]);
    await set(store, [restore('vm1', {
      progress:   100,
      complete:   true,
      conditions: [{
        type: 'InProgress', status: 'False', message: 'Operation complete'
      }]
    })]);

    expect(shown(store)[0].level).toBe(NotificationLevel.Success);
    expect(finish()).toStrictEqual([]);
  });

  it('should keep one notification when the saved ones are loaded after the restore was added', async() => {
    const { store, finish } = realStore();

    registerRestoreNotifications(store);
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

    registerRestoreNotifications(store);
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

  const item = (store, name) => store.getters['notifications/all'].find(({ id }) => id.endsWith(`restore-${ name }`));

  it('should mark a progress notification as unknown when the harvester store is emptied, and update it on return', async() => {
    const { store, finish } = realStore();

    registerRestoreNotifications(store);
    await set(store, [restore('vm1', { progress: 30 })]);

    store.commit('harvester/reset');
    await nextTick();
    await flush();

    expect(item(store, 'vm1')).toMatchObject({
      level: NotificationLevel.Task, message: 'harvester.restore.notification.unknown vm1 local', progress: undefined
    });

    await set(store, [restore('vm1', { progress: 60 })]);
    expect(item(store, 'vm1')).toMatchObject({ level: NotificationLevel.Task, progress: 60 });
    expect(item(store, 'vm1').message).not.toBe('harvester.restore.notification.unknown vm1 local');
    expect(finish()).toStrictEqual([]);
  });

  it('should settle an unknown notification with the result of the restore on return', async() => {
    const { store, finish } = realStore();

    registerRestoreNotifications(store);
    await set(store, [restore('done', { progress: 30 }), restore('bad', { progress: 30 }), restore('gone', { progress: 30 })]);

    store.commit('harvester/reset');
    await nextTick();
    await flush();
    await set(store, [restore('done', { progress: 100, complete: true }), restore('bad', { progress: 30, ...failed })]);

    expect(item(store, 'done').level).toBe(NotificationLevel.Success);
    expect(item(store, 'bad').level).toBe(NotificationLevel.Error);
    expect(item(store, 'gone')).toBeUndefined();
    expect(finish()).toStrictEqual([]);
  });

  it('should mark the progress notifications of the cluster that was left as unknown', async() => {
    const { store, finish } = realStore();

    registerRestoreNotifications(store);
    await set(store, [restore('vm1', { progress: 30 })]);

    store.commit('harvester/reset');
    store.commit('setCluster', 'other');
    await nextTick();
    await flush();

    expect(item(store, 'vm1')).toMatchObject({ message: 'harvester.restore.notification.unknown vm1 local', progress: undefined });
    expect(finish()).toStrictEqual([]);
  });

  it('should mark a progress notification of a cluster that is not open as unknown when starting outside a cluster', async() => {
    const { store, finish } = realStore([restoreNotification(restore('vm1', { progress: 30 }), t, 'local')], false);

    store.commit('setCluster', null);
    registerRestoreNotifications(store);
    await flush();

    expect(item(store, 'vm1')).toMatchObject({ message: 'harvester.restore.notification.unknown vm1 local', progress: undefined });
    expect(finish()).toStrictEqual([]);
  });

  it('should keep the progress of the open cluster while its restores are still loading after a reload', async() => {
    const { store, finish } = realStore([restoreNotification(restore('vm1', { progress: 50 }), t, 'local')], false);

    registerRestoreNotifications(store);
    await flush();

    expect(item(store, 'vm1')).toMatchObject({ message: 'harvester.restore.notification.message vm1 harvester.restore.progress.tooltip.progress', progress: 50 });
    expect(finish()).toStrictEqual([]);
  });

  it('should settle a progress notification left over from before a reload', async() => {
    const { store, finish } = realStore([
      restoreNotification(restore('done', { progress: 50 }), t, 'local'),
      restoreNotification(restore('gone', { progress: 50 }), t, 'local')
    ], false);

    registerRestoreNotifications(store);
    await set(store, [restore('done', { progress: 100, complete: true })]);

    expect(shown(store).map(({ id, level }) => [id, level])).toStrictEqual([['restore/local/default/restore-done', NotificationLevel.Success]]);
    expect(finish()).toStrictEqual([]);
  });
});
