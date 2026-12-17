import { NotificationLevel } from '@shell/types/notifications';
import { HCI } from '../types';
import { restoreErrorMessage, restorePhase } from './backup';
import { RESOURCE_STATE, resourceNotificationId } from './resource-notifications';

const PREFIX = 'restore/';

function restoreState(restore) {
  if (restoreErrorMessage(restore)) {
    return RESOURCE_STATE.FAILED;
  }

  return restore.status?.complete ? RESOURCE_STATE.DONE : RESOURCE_STATE.RUNNING;
}

export function restoreNotification(restore, t, cluster) {
  const id = resourceNotificationId(PREFIX, restore, cluster);
  const name = restore.spec?.target?.name;
  const progress = restore.status?.progress || 0;

  switch (restoreState(restore)) {
  case RESOURCE_STATE.FAILED:
    return {
      id, level: NotificationLevel.Error, title: t('harvester.restore.notification.failedTitle', { name }), message: restoreErrorMessage(restore)
    };
  case RESOURCE_STATE.DONE:
    return {
      id, level: NotificationLevel.Success, title: t('harvester.restore.notification.doneTitle', { name }), message: '', progress: 100
    };
  default:
    return {
      id,
      level:   NotificationLevel.Task,
      title:   t('harvester.restore.notification.title', { name }),
      message: restorePhase(restore) || t(progress ? 'harvester.restore.progress.tooltip.progress' : 'harvester.restore.progress.tooltip.starting'),
      progress
    };
  }
}

export const restoreProgress = {
  type:           HCI.RESTORE,
  prefix:         PREFIX,
  loadErrorTitle: 'harvester.restore.notification.loadFailed',
  state:          restoreState,
  notification:   restoreNotification,
  signature:      (restore) => [
    restore.spec?.target?.name,
    restore.status?.progress,
    restore.status?.complete,
    restoreErrorMessage(restore),
    restorePhase(restore)
  ]
};
