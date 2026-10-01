import { _CLONE } from '@shell/config/query-params';
import pick from 'lodash/pick';
import { PV, LONGHORN, STORAGE_CLASS, LONGHORN_DRIVER } from '@shell/config/types';
import { DESCRIPTION } from '@shell/config/labels-annotations';
import { HCI as HCI_ANNOTATIONS } from '@pkg/harvester/config/labels-annotations';
import { findBy } from '@shell/utils/array';
import { get, clone } from '@shell/utils/object';
import { colorForState } from '@shell/plugins/dashboard-store/resource-class';
import { parseSi } from '@shell/utils/units';
import { HCI, VOLUME_SNAPSHOT } from '../../types';
import HarvesterResource from '../harvester';
import { PRODUCT_NAME as HARVESTER_PRODUCT } from '../../config/harvester';
import { CDI_POPULATOR_KIND } from '../../config/types';
import { LVM_DRIVER } from './storage.k8s.io.storageclass';

const DEGRADED_ERRORS = ['replica scheduling failed', 'precheck new replica failed'];

// PVC data sources that Longhorn populates by cloning (VM clone, volume clone, snapshot restore)
const CLONE_SOURCE_KINDS = ['PersistentVolumeClaim', 'VolumeSnapshot'];

// Longhorn volume.status.cloneStatus.state values while data is still being copied
export const CLONE_PHASE = {
  COPY:    'copy',
  REBUILD: 'rebuild',
};

export const DATA_ENGINE_V1 = 'v1';
export const DATA_ENGINE_V2 = 'v2';

export default class HciPv extends HarvesterResource {
  applyDefaults(_, realMode) {
    const accessModes = realMode === _CLONE ? this.spec.accessModes : [];
    const storage =
      realMode === _CLONE ? this.spec.resources.requests.storage : null;
    const storageClassName =
      realMode === _CLONE ? this.spec.storageClassName : '';

    this['spec'] = {
      accessModes,
      storageClassName,
      volumeName: '',
      resources:  { requests: { storage } }
    };
  }

  get availableActions() {
    let out = super._availableActions;

    const clone = out.find((action) => action.action === 'goToClone');

    if (clone) {
      clone.action = 'goToCloneVolume';
    }

    const exportImageAction = {
      action:  'exportImage',
      enabled: this.hasAction('export') && !this.isEncrypted,
      icon:    'icon icon-external-link',
      label:   this.t('harvester.action.exportImage')
    };
    const takeSnapshotAction = {
      action:  'snapshot',
      enabled: this.hasAction('snapshot'),
      icon:    'icon icon-backup',
      label:   this.t('harvester.action.snapshot'),
    };

    if (this.thirdPartyStorageFeatureEnabled) { // v1.5.0
      out = [
        exportImageAction,
        takeSnapshotAction,
        ...out
      ];
    } else { // v1.4 / v1.3
      if (!this.isLonghorn || !this.isLonghornV2) {
        out = [
          exportImageAction,
          takeSnapshotAction,
          ...out
        ];
      }
    }

    return [
      {
        action:  'cancelExpand',
        enabled: this.hasAction('cancelExpand'),
        icon:    'icon icon-backup',
        label:   this.t('harvester.action.cancelExpand')
      },
      {
        action:  'dataMigration',
        enabled: this.hasAction('dataMigration') && this.createPVCWithDataVolumeFeatureEnabled,
        icon:    'icon icon-copy',
        label:   this.t('harvester.action.dataMigration')
      },
      ...out
    ];
  }

  dataMigration(resources = this) {
    this.$dispatch('promptModal', {
      resources,
      component: 'HarvesterDataMigrationDialog'
    });
  }

  exportImage(resources = this) {
    this.$dispatch('promptModal', {
      resources,
      component: 'HarvesterExportImageDialog'
    });
  }

  cancelExpand(resources = this) {
    this.doActionGrowl('cancelExpand', {});
  }

  snapshot(resources = this) {
    this.$dispatch('promptModal', {
      resources,
      component: 'SnapshotDialog'
    });
  }

  goToCloneVolume(resources = this) {
    this.$dispatch('promptModal', {
      resources,
      component: 'VolumeCloneDialog'
    });
  }

  cleanForNew() {
    this.$dispatch(`cleanForNew`, this);

    delete this.metadata.finalizers;
    const keys = [HCI_ANNOTATIONS.IMAGE_ID, DESCRIPTION];

    this.metadata.annotations = pick(this.metadata.annotations, keys);
  }

  get storageClass() {
    const inStore = this.$rootGetters['currentProduct'].inStore;

    return this.$rootGetters[`${ inStore }/all`](STORAGE_CLASS).find((sc) => sc.name === this.spec.storageClassName);
  }

  get canUpdate() {
    return this.hasLink('update');
  }

  get stateDisplay() {
    const volumeError = this.relatedPV?.metadata?.annotations?.[HCI_ANNOTATIONS.VOLUME_ERROR];
    const degradedVolume = DEGRADED_ERRORS.includes(volumeError);
    const status = this?.status?.phase === 'Bound' && !volumeError && this.isLonghornVolumeReady ? 'Ready' : 'Not Ready';

    const conditions = this?.status?.conditions || [];

    if (findBy(conditions, 'type', 'Resizing')?.status === 'True') {
      return 'Resizing';
    } else if (!!this.attachVM && !volumeError) {
      return 'In-use';
    } else if (degradedVolume) {
      return 'Degraded';
    } else {
      return status;
    }
  }

  // state is similar with stateDisplay, the reason we keep this property is the status of In-use should not be displayed on vm detail page
  get state() {
    const volumeError = this.relatedPV?.metadata?.annotations?.[HCI_ANNOTATIONS.VOLUME_ERROR];
    const degradedVolume = DEGRADED_ERRORS.includes(volumeError);
    let status = this?.status?.phase === 'Bound' && !volumeError ? 'Ready' : 'Not Ready';

    const conditions = this?.status?.conditions || [];

    if (degradedVolume) {
      status = 'Degraded';
    }

    if (findBy(conditions, 'type', 'Resizing')?.status === 'True') {
      status = 'Resizing';
    }

    return status;
  }

  get stateColor() {
    const state = this.stateDisplay;

    return colorForState(state);
  }

  get stateDescription() {
    return (
      super.stateDescription
    );
  }

  get detailLocation() {
    const detailLocation = clone(this._detailLocation);

    detailLocation.params.resource = HCI.VOLUME;

    return detailLocation;
  }

  get doneOverride() {
    const detailLocation = clone(this._detailLocation);

    delete detailLocation.params.namespace;
    delete detailLocation.params.id;
    detailLocation.params.resource = HCI.VOLUME;
    detailLocation.name = `${ HARVESTER_PRODUCT }-c-cluster-resource`;

    return detailLocation;
  }

  get parentNameOverride() {
    return this.$rootGetters['i18n/t'](`typeLabel."${ HCI.VOLUME }"`, { count: 1 }).trim();
  }

  get parentLocationOverride() {
    return this.doneOverride;
  }

  get phaseState() {
    return this.status?.phase || 'N/A';
  }

  get attachVM() {
    const allVMs = this.$rootGetters['harvester/all'](HCI.VM) || [];

    const findAttachVM = (vm) => {
      const attachVolumes = vm.spec.template?.spec?.volumes || [];

      if (vm.namespace === this.namespace && attachVolumes.length > 0) {
        return attachVolumes.find((vol) => vol.persistentVolumeClaim?.claimName === this.name);
      }

      return null;
    };

    return allVMs.find(findAttachVM);
  }

  get attachVMName() {
    return this.attachVM?.nameDisplay || this.attachVM?.metadata?.name || '';
  }

  get isAvailable() {
    const unAvailable = ['Resizing', 'Not Ready'];

    return !unAvailable.includes(this.stateDisplay);
  }

  get volumeSort() {
    const volume = this.spec?.resources?.requests?.storage || 0;

    return parseInt(volume);
  }

  get isSystemResource() {
    const systemNamespaces = this.$rootGetters['systemNamespaces'];

    if (systemNamespaces.includes(this.metadata?.namespace)) {
      return true;
    }

    return false;
  }

  get isEncrypted() {
    return this.relatedPV?.spec?.csi?.volumeAttributes?.encrypted === 'true';
  }

  get longhornVolume() {
    const inStore = this.$rootGetters['currentProduct'].inStore;

    return this.$rootGetters[`${ inStore }/all`](LONGHORN.VOLUMES).find((v) => v.metadata?.name === this.spec?.volumeName);
  }

  get longhornEngine() {
    const inStore = this.$rootGetters['currentProduct'].inStore;

    return this.$rootGetters[`${ inStore }/all`](LONGHORN.ENGINES).find((v) => v.spec?.volumeName === this.spec?.volumeName);
  }

  get isCloneTarget() {
    return CLONE_SOURCE_KINDS.includes(this.spec?.dataSource?.kind);
  }

  get isLonghornCloneTarget() {
    return this.isLonghorn && this.isCloneTarget;
  }

  /**
   * Progress of the clone populating this PVC, or null if it isn't a clone target / is done.
   * Only Longhorn reports a percentage, in two phases: copying the data into one replica
   * (engine.status.cloneStatus), then rebuilding the remaining replicas (engine.status.rebuildStatus).
   * Its engine monitor refreshes both every ~5s and Steve pushes the change over the websocket,
   * so it moves without UI polling.
   * Other CSI drivers have no progress API, so `progress` is undefined until the PVC binds.
   * `needsConsumer` marks stages that only advance once the VM is scheduled and attaches the volume.
   */
  get cloneProgress() {
    if (!this.isCloneTarget) {
      return null;
    }

    const size = parseSi(this.spec?.resources?.requests?.storage || '0');
    const isBound = !!this.spec?.volumeName;

    if (!this.isLonghorn) {
      return isBound ? null : {
        volumeName: this.metadata.name, phase: CLONE_PHASE.COPY, progress: undefined, inProgress: true, needsConsumer: true, size
      };
    }

    // PVC not bound yet: Longhorn hasn't created the volume, so the copy hasn't started
    // (with a WaitForFirstConsumer storage class it won't until the VM is scheduled)
    if (!isBound) {
      return {
        volumeName: this.metadata.name, phase: CLONE_PHASE.COPY, progress: 0, inProgress: true, needsConsumer: true, size
      };
    }

    const longhornVolume = this.longhornVolume;
    const state = longhornVolume?.status?.cloneStatus?.state || '';

    if (!longhornVolume?.spec?.dataSource || state === 'failed') {
      return null;
    }

    if (state === 'completed') {
      return null;
    }

    if (state === 'copy-completed-awaiting-healthy') {
      // The copy landed in one replica; the others are rebuilt over the network once a consumer
      // attaches the volume (the VM may already be running, but the volume stays degraded until then)
      const rebuildProgress = Object.values(this.longhornEngine?.status?.rebuildStatus || {}).map((s) => s?.progress || 0);

      return {
        volumeName:    this.metadata.name,
        phase:         CLONE_PHASE.REBUILD,
        progress:      rebuildProgress.length ? Math.min(...rebuildProgress) : 0,
        inProgress:    true,
        needsConsumer: true,
        size,
      };
    }

    // A deep-copy clone streams into one replica, linked clones into all of them
    const replicaProgress = Object.values(this.longhornEngine?.status?.cloneStatus || {}).map((s) => s?.progress || 0);

    return {
      volumeName: this.metadata.name,
      phase:      CLONE_PHASE.COPY,
      progress:   replicaProgress.length ? Math.min(...replicaProgress) : 0,
      inProgress: true,
      size,
    };
  }

  // https://github.com/longhorn/longhorn-manager/blob/master/api/model.go#L1151
  get isLonghornVolumeReady() {
    let ready = true;
    const longhornVolume = this.longhornVolume || {};

    const scheduledCondition = (longhornVolume?.status?.conditions || []).find((c) => c.type === 'Scheduled' || c.type === 'scheduled') || {};

    if ((longhornVolume?.spec?.nodeID === '' && longhornVolume?.status?.state !== 'detached') ||
          (longhornVolume?.status?.state === 'detached' && scheduledCondition.status !== 'True') ||
          longhornVolume?.status?.robustness === 'faulted' ||
          longhornVolume?.status?.restoreRequired ||
          longhornVolume?.status?.cloneStatus?.state === 'failed'
    ) {
      ready = false;
    }

    return ready;
  }

  get relatedVolumeSnapshotCounts() {
    const snapshots = this.$rootGetters['harvester/all'](VOLUME_SNAPSHOT);

    return snapshots.filter((snapshot) => {
      const volumeId = `${ snapshot.metadata?.namespace }/${ snapshot.spec?.source?.persistentVolumeClaimName }`;
      const kind = snapshot.metadata?.ownerReferences?.[0]?.kind;

      return volumeId === this.id && kind === 'PersistentVolumeClaim';
    });
  }

  get originalSnapshot() {
    if (this.spec?.dataSource) {
      return this.$rootGetters['harvester/all'](VOLUME_SNAPSHOT).find((V) => V.metadata?.name === this.spec.dataSource.name);
    } else {
      return null;
    }
  }

  get source() {
    const imageId = get(this, `metadata.annotations."${ HCI_ANNOTATIONS.IMAGE_ID }"`);

    return imageId ? 'image' : 'data';
  }

  get warnDeletionMessage() {
    return this.t('harvester.volume.promptRemove.tips');
  }

  get relatedPV() {
    return this.$rootGetters['harvester/byId'](PV, this.spec?.volumeName);
  }

  get volumeProvider() {
    return this.relatedPV?.spec.csi?.driver;
  }

  get dataEngine() {
    return this.relatedPV?.spec.csi?.volumeAttributes?.dataEngine;
  }

  get isLvm() {
    return this.volumeProvider === LVM_DRIVER;
  }

  get isLonghorn() {
    return this.volumeProvider === LONGHORN_DRIVER;
  }

  get isLonghornV1() {
    return this.isLonghorn && !this.isLonghornV2;
  }

  get isLonghornV2() {
    return this.dataEngine === DATA_ENGINE_V2;
  }

  get isBlockVolume() {
    return this.spec?.volumeMode === 'Block';
  }

  get isCreatedForDataVolume() {
    return !!this.metadata?.annotations?.[HCI_ANNOTATIONS.CDI_CREATED_FOR_DATA_VOLUME];
  }

  get isGoldenImageVolume() {
    return this?.metadata?.annotations?.[HCI_ANNOTATIONS.GOLDEN_IMAGE] === 'true';
  }

  get isCDIPopulatorVolume() {
    const kind = this?.metadata?.annotations?.[HCI_ANNOTATIONS.CDI_POPULATOR_KIND];

    return kind === CDI_POPULATOR_KIND.VOLUME_IMPORT_SOURCE || kind === CDI_POPULATOR_KIND.VOLUME_CLONE_SOURCE;
  }

  get thirdPartyStorageFeatureEnabled() {
    return this.$rootGetters['harvester-common/getFeatureEnabled']('thirdPartyStorage');
  }

  get createPVCWithDataVolumeFeatureEnabled() {
    return this.$rootGetters['harvester-common/getFeatureEnabled']('createPVCWithDataVolume');
  }

  get resourceExternalLink() {
    const host = window.location.host;
    const { params } = this.currentRoute();
    const volumeName = this.spec?.volumeName;

    if (!this.isLonghorn) {
      return null;
    }

    if (!volumeName) {
      return null;
    }

    return {
      tipsKey: 'harvester.volume.externalLink.tips',
      url:     `https://${ host }/k8s/clusters/${ params.cluster }/api/v1/namespaces/longhorn-system/services/http:longhorn-frontend:80/proxy/#/volume/${ volumeName }`
    };
  }

  get customValidationRules() {
    return [
      {
        nullable:   false,
        path:       'spec.resources.requests.storage',
        required:   true,
        validators: ['volumeSize']
      },
    ];
  }
}
