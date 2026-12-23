import { MANAGEMENT } from '@shell/config/types';
import { CONFIGURABLE_TABLES } from '@shell/store/features';

/**
 * The shell's table views feature (@rancher/shell 3.0.14), disabled, for the management store. Only kept in the
 * store, nothing is saved.
 */
export function tableViewsOffFeature() {
  return {
    id:       CONFIGURABLE_TABLES,
    type:     MANAGEMENT.FEATURE,
    metadata: { name: CONFIGURABLE_TABLES },
    spec:     { value: false },
    status:   {
      default: true, dynamic: true, lockedValue: null
    },
  };
}

/**
 * The table views as the shell reads them: the server's feature, or the shell's default, on, when the server has none
 */
function tableViewsOn(getters) {
  try {
    return !!getters['features/get'](CONFIGURABLE_TABLES);
  } catch {
    // A shell that doesn't know the feature has no table views
    return false;
  }
}

/**
 * Keep the shell's table views off in standalone. Shell 3.0.14 gives them to every standalone list, and they drop the
 * filters the lists put in the table header, which also leaves the Images list without rows.
 *
 * The shell reads them as on before the server's features load, when the embedded Rancher has no such feature
 * (before 2.16), and when it has the feature on (2.16+, by default). Each time, put the feature, disabled, in the
 * store. The server's copy can replace it later (a reload of the features) or change in place (a change event), so
 * this watches the value the shell reads rather than whether the feature is there.
 */
export function keepTableViewsOff(store) {
  const turnOff = () => store.dispatch('management/load', { data: tableViewsOffFeature() });

  // Before watching, so the watcher starts from off and sees the next change to on, even one in the same tick
  if (tableViewsOn(store.getters)) {
    turnOff();
  }

  store.watch(
    (_state, getters) => tableViewsOn(getters),
    (on) => {
      if (on) {
        turnOff();
      }
    }
  );
}
