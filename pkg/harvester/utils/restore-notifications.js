import { NotificationLevel } from '@shell/types/notifications';
import { HCI } from '../types';
import { restoreErrorMessage, restorePhase } from './backup';

const PREFIX = 'restore/';
const WATCHED_KEYS = ['level', 'title', 'message', 'progress'];

const isRunning = (restore) => !restoreErrorMessage(restore) && !restore.status?.complete;

function notificationId(restore, cluster) {
  return `${ PREFIX }${ cluster }/${ restore.metadata?.namespace }/${ restore.metadata?.name }`;
}

export function restoreNotification(restore, t, cluster) {
  const id = notificationId(restore, cluster);
  const name = restore.spec?.target?.name;
  const progress = restore.status?.progress || 0;

  if (restoreErrorMessage(restore)) {
    return {
      id, level: NotificationLevel.Error, title: t('harvester.restore.notification.failedTitle', { name }), message: restoreErrorMessage(restore)
    };
  }

  if (restore.status?.complete) {
    return {
      id, level: NotificationLevel.Success, title: t('harvester.restore.notification.doneTitle', { name }), message: '', progress: 100
    };
  }

  return {
    id,
    level:   NotificationLevel.Task,
    title:   t('harvester.restore.notification.title', { name }),
    message: restorePhase(restore) || t(progress ? 'harvester.restore.progress.tooltip.progress' : 'harvester.restore.progress.tooltip.starting'),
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
    const running = isRunning(restore);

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
        actions.push({ type: 'replace', notification });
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
        message:  t('harvester.restore.notification.unknown'),
        progress: undefined
      }
    }));
}

function notificationsOf(getters, cluster) {
  const prefix = `${ PREFIX }${ cluster }/`;

  return getters['notifications/all'].filter((notification) => notification.id?.startsWith(prefix));
}

export function registerRestoreNotifications(store) {
  const run = {
    busy: false, again: false, tracked: null
  };

  const perform = async(action) => {
    if (action.type === 'add') {
      await store.dispatch('notifications/add', action.notification);
    } else if (action.type === 'update') {
      await store.dispatch('notifications/update', action.notification);
    } else if (action.type === 'replace') {
      await store.dispatch('notifications/remove', action.notification.id);
      await store.dispatch('notifications/add', action.notification);
    } else {
      await store.dispatch('notifications/remove', action.id);
    }
  };

  const syncNow = async() => {
    if (run.busy) {
      run.again = true;

      return;
    }

    run.busy = true;

    try {
      do {
        run.again = false;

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

        await actions.reduce((previous, action) => previous.then(() => perform(action)), Promise.resolve());
      } while (run.again);
    } finally {
      run.busy = false;
    }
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
      const existing = notificationsOf(getters, cluster);
      const unsettled = new Set(existing.filter(({ level }) => level === NotificationLevel.Task || level === NotificationLevel.Error).map(({ id }) => id));
      const relevant = loaded ? getters['harvester/all'](HCI.RESTORE).filter((restore) => isRunning(restore) || unsettled.has(notificationId(restore, cluster))) : [];
      const shown = (notification) => [notification.id, ...WATCHED_KEYS.map((key) => notification[key])];

      return JSON.stringify([
        loaded,
        cluster,
        relevant.map((restore) => shown(restoreNotification(restore, getters['i18n/t'], cluster))),
        existing.map(shown)
      ]);
    },
    syncNow,
    { immediate: true }
  );
}
