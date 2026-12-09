export const DEFAULT_FS_FREEZE_DEADLINE = '1s';

/**
 * Generate filesystem freeze deadline options with i18n translations
 * @param {Function} t - i18n translation function
 * @returns {Array} Array of deadline options
 */
export function getFsFreezeDeadlineOptions(t) {
  return [
    {
      label: t('generic.duration.infinite'),
      value: '0s'
    },
    {
      label: t('generic.duration.1s'),
      value: '1s'
    },
    {
      label: t('generic.duration.5s'),
      value: '5s'
    },
    {
      label: t('generic.duration.10s'),
      value: '10s'
    },
    {
      label: t('generic.duration.30s'),
      value: '30s'
    },
    {
      label: t('generic.duration.1m'),
      value: '1m'
    },
    {
      label: t('generic.duration.3m'),
      value: '3m'
    },
    {
      label: t('generic.duration.5m'),
      value: '5m'
    }
  ];
}

export function restoreErrorMessage(restore) {
  const conditions = restore?.status?.conditions || [];
  const error = conditions.find((c) => c.type === 'Progressing' && c.status === 'False' && c.reason === 'Error');

  return error?.message || '';
}

export function restorePhase(restore) {
  const conditions = restore?.status?.conditions || [];
  const progressing = conditions.find((c) => c.type === 'Progressing' && c.status === 'True');

  return progressing?.message || '';
}

export function pendingNewVmRestores(restores = []) {
  return restores
    .filter((r) => r.spec?.newVM && !r.status?.complete && !r.status?.targetUID)
    .map((r) => ({
      id:        `${ r.metadata?.namespace }/${ r.metadata?.name }`,
      namespace: r.metadata?.namespace,
      name:      r.spec?.target?.name,
      error:     restoreErrorMessage(r),
      phase:     restorePhase(r),
      progress:  {
        type:       'restore',
        percentage: r.status?.progress || 0,
        complete:   false,
        details:    { volumes: r.status?.restores || [] }
      }
    }));
}
