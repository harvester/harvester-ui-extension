import { NotificationLevel } from '@shell/types/notifications';

export const RESOURCE_STATE = {
  RUNNING: 'running',
  DONE:    'done',
  FAILED:  'failed'
};

export function resourceNotificationId(prefix, resource, cluster) {
  return `${ prefix }${ cluster }/${ resource.metadata?.namespace }/${ resource.metadata?.name }`;
}

const WATCHED_KEYS = ['level', 'title', 'message', 'progress'];

function changesBetween(current, notification) {
  return Object.fromEntries(WATCHED_KEYS.filter((key) => current[key] !== notification[key]).map((key) => [key, notification[key]]));
}

export function syncResourceNotifications(definition, resources, existing, t, cluster) {
  const actions = [];
  const byId = new Map(existing.map((notification) => [notification.id, notification]));
  const present = new Set();

  resources.forEach((resource) => {
    const id = resourceNotificationId(definition.prefix, resource, cluster);
    const current = byId.get(id);
    const running = definition.state(resource) === RESOURCE_STATE.RUNNING;

    present.add(id);

    if (!current) {
      if (running) {
        actions.push({ type: 'add', notification: definition.notification(resource, t, cluster) });
      }

      return;
    }

    const notification = definition.notification(resource, t, cluster);

    if (!running) {
      if (current.level === NotificationLevel.Task) {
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

function notificationsIn(getters, definition, cluster) {
  const prefix = `${ definition.prefix }${ cluster }/`;

  return (getters['notifications/all'] || []).filter((notification) => notification.id?.startsWith(prefix));
}

function clusterOf(getters) {
  return getters['clusterId'];
}

const registered = new WeakMap();

export function registerResourceNotifications(store, definition) {
  const prefixes = registered.get(store) || new Set();

  registered.set(store, prefixes);

  if (prefixes.has(definition.prefix)) {
    return;
  }

  prefixes.add(definition.prefix);

  const run = { busy: false, again: false };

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

        const cluster = clusterOf(store.getters);

        if (cluster && store.getters['harvester/haveAll']?.(definition.type)) {
          const actions = syncResourceNotifications(
            definition,
            store.getters['harvester/all'](definition.type),
            notificationsIn(store.getters, definition, cluster),
            store.getters['i18n/t'],
            cluster
          );

          await actions.reduce((previous, action) => previous.then(() => perform(action)), Promise.resolve());
        }
      } while (run.again);
    } finally {
      run.busy = false;
    }
  };

  store.watch(
    (_state, getters) => !!getters['harvester/schemaFor']?.(definition.type),
    (hasSchema) => {
      if (hasSchema) {
        store.dispatch('harvester/findAll', { type: definition.type }).catch((err) => {
          store.dispatch('growl/fromError', { title: store.getters['i18n/t'](definition.loadErrorTitle), err }, { root: true });
        });
      }
    },
    { immediate: true }
  );

  store.watch(
    (_state, getters) => {
      const cluster = clusterOf(getters);
      const loaded = !!cluster && !!getters['harvester/haveAll']?.(definition.type);
      const existing = notificationsIn(getters, definition, cluster);
      const withProgress = new Set(existing.filter(({ level }) => level === NotificationLevel.Task).map(({ id }) => id));
      const relevant = loaded ? getters['harvester/all'](definition.type).filter((resource) => definition.state(resource) === RESOURCE_STATE.RUNNING || withProgress.has(resourceNotificationId(definition.prefix, resource, cluster))) : [];

      return JSON.stringify([
        loaded,
        cluster,
        relevant.map((resource) => [resourceNotificationId(definition.prefix, resource, cluster), ...definition.signature(resource)]),
        existing.map(({
          id, level, title, message, progress
        }) => [id, level, title, message, progress])
      ]);
    },
    syncNow,
    { immediate: true }
  );
}
