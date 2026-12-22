import { NotificationLevel } from '@shell/types/notifications';
import { HCI } from '../types';
import { isRestoreRunning, restoreErrorMessage, restorePhase } from './backup';

const PREFIX = 'restore/';
const WATCHED_KEYS = ['level', 'title', 'message', 'progress'];
const ACTION = {
  ADD:    'add',
  UPDATE: 'update',
  SETTLE: 'settle',
  REMOVE: 'remove'
};

function notificationId(restore, cluster) {
  return `${ PREFIX }${ cluster }/${ restore.metadata?.namespace }/${ restore.metadata?.name }`;
}

export function restoreNotification(restore, t, cluster, clusterName) {
  const id = notificationId(restore, cluster);
  const name = restore.spec?.target?.name;
  const data = { name, cluster: clusterName || cluster };
  const error = restoreErrorMessage(restore);
  const progress = restore.status?.progress || 0;

  if (error) {
    return {
      id, data, level: NotificationLevel.Error, title: t('harvester.restore.notification.failedTitle'), message: t('harvester.restore.notification.failedMessage', { name, error })
    };
  }

  if (restore.status?.complete) {
    return {
      id, data, level: NotificationLevel.Success, title: t('harvester.restore.notification.doneTitle'), message: t('harvester.restore.notification.doneMessage', { name }), progress: 100
    };
  }

  const phase = restorePhase(restore) || t(progress ? 'harvester.restore.progress.tooltip.progress' : 'harvester.restore.progress.tooltip.starting');

  return {
    id,
    data,
    level:   NotificationLevel.Task,
    title:   t('harvester.restore.notification.title'),
    message: t('harvester.restore.notification.message', { name, phase }),
    progress
  };
}

function changesBetween(current, notification) {
  return Object.fromEntries(WATCHED_KEYS.filter((key) => current[key] !== notification[key]).map((key) => [key, notification[key]]));
}

export function syncRestoreNotifications(restores, existing, t, cluster, clusterName) {
  const actions = [];
  const byId = new Map(existing.map((notification) => [notification.id, notification]));
  const present = new Set();

  restores.forEach((restore) => {
    const id = notificationId(restore, cluster);
    const current = byId.get(id);
    const running = isRestoreRunning(restore);

    present.add(id);

    if (!current) {
      if (running) {
        actions.push({ type: ACTION.ADD, notification: restoreNotification(restore, t, cluster, clusterName) });
      }

      return;
    }

    const notification = restoreNotification(restore, t, cluster, clusterName);

    if (!running) {
      if (current.level !== notification.level) {
        actions.push({ type: ACTION.SETTLE, notification });
      }
    } else {
      const changes = changesBetween(current, notification);

      if (Object.keys(changes).length) {
        actions.push({ type: ACTION.UPDATE, notification: { id, ...changes } });
      }
    }
  });

  existing
    .filter((notification) => notification.level === NotificationLevel.Task && !present.has(notification.id))
    .forEach((notification) => actions.push({ type: ACTION.REMOVE, id: notification.id }));

  return actions;
}

export function abandonRestoreNotifications(existing, t) {
  return existing
    .filter((notification) => notification.level === NotificationLevel.Task)
    .map((notification) => ({
      type:         ACTION.UPDATE,
      notification: {
        id:       notification.id,
        message:  t('harvester.restore.notification.unknown', { name: notification.data?.name, cluster: notification.data?.cluster }),
        progress: undefined
      }
    }))
    .filter(({ notification }) => {
      const current = existing.find((item) => item.id === notification.id);

      return current.message !== notification.message || current.progress !== undefined;
    });
}

function notificationsOf(getters, cluster) {
  const prefix = `${ PREFIX }${ cluster }/`;

  return getters['notifications/all'].filter((notification) => notification.id?.startsWith(prefix));
}

function foreignNotifications(getters, cluster) {
  const own = cluster ? `${ PREFIX }${ cluster }/` : null;

  return getters['notifications/all'].filter((notification) => notification.id?.startsWith(PREFIX) && !(own && notification.id.startsWith(own)));
}

function restoreSyncState(getters) {
  const cluster = getters['clusterId'];
  const loaded = !!cluster && !!getters['harvester/haveAll']?.(HCI.RESTORE);
  const actions = loaded ? syncRestoreNotifications(
    getters['harvester/all'](HCI.RESTORE),
    notificationsOf(getters, cluster),
    getters['i18n/t'],
    cluster,
    getters['currentCluster']?.nameDisplay
  ) : [];

  return {
    cluster, loaded, actions
  };
}

export function registerRestoreNotifications(store) {
  const run = { queue: Promise.resolve(), tracked: null };

  const perform = async(action) => {
    switch (action.type) {
    case ACTION.ADD:
      await store.dispatch('notifications/add', action.notification);
      break;
    case ACTION.UPDATE:
      await store.dispatch('notifications/update', action.notification);
      break;
    case ACTION.SETTLE:
      await store.dispatch('notifications/update', {
        progress: undefined, ...action.notification, read: false, created: new Date()
      });
      await store.dispatch('growl/notification', action.notification, { root: true });
      break;
    default:
      await store.dispatch('notifications/remove', action.id);
    }
  };

  const syncOnce = async() => {
    const { cluster, loaded, actions } = restoreSyncState(store.getters);
    const emptied = run.tracked && run.tracked === cluster && !loaded ? notificationsOf(store.getters, cluster) : [];
    const stale = foreignNotifications(store.getters, cluster).concat(emptied);
    const abandoned = abandonRestoreNotifications(stale, store.getters['i18n/t']);

    run.tracked = loaded ? cluster : null;

    for (const action of abandoned.concat(actions)) {
      await perform(action);
    }
  };

  const syncNow = () => {
    run.queue = run.queue.then(syncOnce).catch((err) => {
      return store.dispatch('growl/fromError', { title: store.getters['i18n/t']('harvester.restore.notification.syncFailed'), err }, { root: true });
    });

    return run.queue;
  };

  store.watch(
    (_state, getters) => !!getters['harvester/schemaFor']?.(HCI.RESTORE),
    (hasSchema) => {
      if (hasSchema) {
        store.dispatch('harvester/findAll', { type: HCI.RESTORE }).catch((err) => {
          store.dispatch('growl/fromError', { title: store.getters['i18n/t']('harvester.restore.notification.loadFailed'), err }, { root: true });
        });
      }
    },
    { immediate: true }
  );

  store.watch(
    (_state, getters) => {
      const { cluster, loaded, actions } = restoreSyncState(getters);

      return JSON.stringify([loaded, cluster, actions]);
    },
    syncNow,
    { immediate: true }
  );
}
