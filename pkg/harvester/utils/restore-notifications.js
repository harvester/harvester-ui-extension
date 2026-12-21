import { NotificationLevel } from '@shell/types/notifications';
import { HCI } from '../types';
import { isRestoreRunning, restoreErrorMessage, restorePhase } from './backup';

const PREFIX = 'restore/';
const WATCHED_KEYS = ['level', 'title', 'message', 'progress'];

function notificationId(restore, cluster) {
  return `${ PREFIX }${ cluster }/${ restore.metadata?.namespace }/${ restore.metadata?.name }`;
}

export function restoreNotification(restore, t, cluster) {
  const id = notificationId(restore, cluster);
  const name = restore.spec?.target?.name;
  const data = { name };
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

export function syncRestoreNotifications(restores, existing, t, cluster) {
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
        actions.push({ type: 'add', notification: restoreNotification(restore, t, cluster) });
      }

      return;
    }

    const notification = restoreNotification(restore, t, cluster);

    if (!running) {
      if (current.level !== notification.level) {
        actions.push({ type: 'settle', notification });
      }
    } else {
      const changes = changesBetween(current, notification);

      if (Object.keys(changes).length) {
        actions.push({ type: 'update', notification: { id, ...changes } });
      }
    }
  });

  existing
    .filter((notification) => notification.level === NotificationLevel.Task && !present.has(notification.id))
    .forEach((notification) => actions.push({ type: 'remove', id: notification.id }));

  return actions;
}

export function abandonRestoreNotifications(existing, t) {
  return existing
    .filter((notification) => notification.level === NotificationLevel.Task)
    .map((notification) => ({
      type:         'update',
      notification: {
        id:       notification.id,
        message:  t('harvester.restore.notification.unknown', { name: notification.data?.name }),
        progress: undefined
      }
    }));
}

function notificationsOf(getters, cluster) {
  const prefix = `${ PREFIX }${ cluster }/`;

  return getters['notifications/all'].filter((notification) => notification.id?.startsWith(prefix));
}

export function registerRestoreNotifications(store) {
  const run = { queue: Promise.resolve(), tracked: null };

  const perform = async(action) => {
    if (action.type === 'add') {
      await store.dispatch('notifications/add', action.notification);
    } else if (action.type === 'update') {
      await store.dispatch('notifications/update', action.notification);
    } else if (action.type === 'settle') {
      await store.dispatch('notifications/update', {
        progress: undefined, ...action.notification, read: false, created: new Date()
      });
      await store.dispatch('growl/notification', action.notification, { root: true });
    } else {
      await store.dispatch('notifications/remove', action.id);
    }
  };

  const syncOnce = async() => {
    const cluster = store.getters['clusterId'];
    const loaded = !!cluster && !!store.getters['harvester/haveAll']?.(HCI.RESTORE);
    let actions = [];

    if (run.tracked && (run.tracked !== cluster || !loaded)) {
      actions = abandonRestoreNotifications(notificationsOf(store.getters, run.tracked), store.getters['i18n/t']);
      run.tracked = null;
    }

    if (loaded) {
      run.tracked = cluster;
      actions = actions.concat(syncRestoreNotifications(
        store.getters['harvester/all'](HCI.RESTORE),
        notificationsOf(store.getters, cluster),
        store.getters['i18n/t'],
        cluster
      ));
    }

    for (const action of actions) {
      await perform(action);
    }
  };

  const syncNow = () => {
    run.queue = run.queue.catch(() => {}).then(syncOnce);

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
      const cluster = getters['clusterId'];
      const loaded = !!cluster && !!getters['harvester/haveAll']?.(HCI.RESTORE);
      const actions = loaded ? syncRestoreNotifications(
        getters['harvester/all'](HCI.RESTORE),
        notificationsOf(getters, cluster),
        getters['i18n/t'],
        cluster
      ) : [];

      return JSON.stringify([loaded, cluster, actions]);
    },
    syncNow,
    { immediate: true }
  );
}
