<script>
import { mapGetters } from 'vuex';

import { PVC, STORAGE_CLASS } from '@shell/config/types';
import { exceptionToErrorsArray } from '@shell/utils/error';
import { sortBy } from '@shell/utils/sort';
import { parseSi } from '@shell/utils/units';
import { HCI } from '../types';
import { parseVolumeClaimTemplates } from '@pkg/harvester/utils/vm';
import { isInternalStorageClass } from '../utils/storage-class';
import {
  VOLUME_MODE_BLOCK,
  VOLUME_MODE_FILESYSTEM,
  preferredClaimProperties,
  filesystemOverhead,
  minTargetBytes,
  suggestedTargetGi,
  defaultTargetName,
} from '../utils/storage-migration';

import { Card } from '@components/Card';
import { Banner } from '@components/Banner';
import { RadioGroup } from '@components/Form/Radio';
import { LabeledInput } from '@components/Form/LabeledInput';
import AsyncButton from '@shell/components/AsyncButton';
import LabeledSelect from '@shell/components/form/LabeledSelect';
import UnitInput from '@shell/components/form/UnitInput';

const STORAGE_PROFILE = 'cdi.kubevirt.io.storageprofile';
const CDI_CONFIG = 'cdi.kubevirt.io.cdiconfig';
const LONGHORN_DRIVER = 'driver.longhorn.io';
const GI = 1024 * 1024 * 1024;

export const TARGET_NEW = 'new';
export const TARGET_EXISTING = 'existing';

export default {
  name: 'HarvesterStorageMigrationDialog',

  emits: ['close'],

  components: {
    AsyncButton, Banner, Card, LabeledInput, LabeledSelect, RadioGroup, UnitInput
  },

  props: {
    resources: {
      type:     Array,
      required: true
    }
  },

  async fetch() {
    const [pvcs, vms] = await Promise.all([
      this.actionResource.findInNamespace(PVC),
      this.actionResource.findInNamespace(HCI.VM),
    ]);

    this.allPVCs = pvcs;
    this.namespaceVMs = vms;

    if (this.newVolumeEnabled) {
      await this.fetchNewVolumeData();
    }
  },

  data() {
    return {
      sourceVolume:           '',
      targetVolume:           '',
      errors:                 [],
      allPVCs:                [],
      namespaceVMs:           [],
      targetMode:             TARGET_NEW,
      targetStorageClassName: '',
      targetName:             '',
      targetNameEdited:       false,
      targetSizeGi:           null,
      storageClasses:         [],
      storageProfiles:        [],
      cdiConfig:              null,
    };
  },

  computed: {
    ...mapGetters({ t: 'i18n/t' }),

    actionResource() {
      return this.resources[0];
    },

    newVolumeEnabled() {
      return !!this.$store.getters['harvester-common/getFeatureEnabled']('storageMigrationNewVolume');
    },

    isNewTarget() {
      return this.newVolumeEnabled && this.targetMode === TARGET_NEW;
    },

    targetModeOptions() {
      return [
        { label: this.t('harvester.modal.storageMigration.fields.targetMode.new'), value: TARGET_NEW },
        { label: this.t('harvester.modal.storageMigration.fields.targetMode.existing'), value: TARGET_EXISTING },
      ];
    },

    sourcePVC() {
      return this.namespacePVCs.find((pvc) => pvc.metadata.name === this.sourceVolume);
    },

    sourceBytes() {
      // the request is only a minimum: a claim can bind to a larger volume, and the VM sees the bound capacity
      const requested = this.sourcePVC?.spec?.resources?.requests?.storage;
      const capacity = this.sourcePVC?.status?.capacity?.storage;

      return Math.max(requested ? parseSi(requested) : 0, capacity ? parseSi(capacity) : 0);
    },

    storageClassOptions() {
      return sortBy(
        this.storageClasses
          .filter((sc) => !isInternalStorageClass(sc.metadata?.name))
          .map((sc) => ({
            label: sc.metadata?.name,
            value: sc.metadata?.name
          })),
        'label'
      );
    },

    targetClaimProperties() {
      const name = this.targetStorageClassName;

      if (!name) {
        return null;
      }

      const profile = this.storageProfiles.find((p) => p.metadata?.name === name);
      const preferred = preferredClaimProperties(profile);

      if (preferred) {
        return preferred;
      }

      // No StorageProfile (or no permission to read it): Longhorn serves Block, other drivers get Filesystem
      const sc = this.storageClasses.find((c) => c.metadata?.name === name);

      return sc?.provisioner === LONGHORN_DRIVER ? { volumeMode: VOLUME_MODE_BLOCK, accessModes: ['ReadWriteMany'] } : { volumeMode: VOLUME_MODE_FILESYSTEM, accessModes: ['ReadWriteOnce'] };
    },

    targetMinBytes() {
      if (!this.targetClaimProperties) {
        return 0;
      }

      return minTargetBytes(this.sourceBytes, this.targetClaimProperties.volumeMode, filesystemOverhead(this.cdiConfig, this.targetStorageClassName));
    },

    targetMinGi() {
      return suggestedTargetGi(this.targetMinBytes);
    },

    targetSizeTooSmall() {
      return !!this.targetSizeGi && this.targetSizeGi * GI < this.targetMinBytes;
    },

    targetSummary() {
      if (!this.targetClaimProperties) {
        return '';
      }

      return this.t('harvester.modal.storageMigration.fields.targetSummary', {
        volumeMode:  this.targetClaimProperties.volumeMode,
        accessModes: this.targetClaimProperties.accessModes.join(', '),
        minGi:       this.targetMinGi,
      });
    },

    sourceVolumeOptions() {
      const volumes = this.actionResource.spec?.template?.spec?.volumes || [];

      return sortBy(
        volumes
          .map((v) => v.persistentVolumeClaim?.claimName)
          .filter((name) => !!name)
          .map((name) => ({
            label: name,
            value: name
          })),
        'label'
      );
    },

    namespacePVCs() {
      return this.allPVCs.filter((pvc) => pvc.metadata.namespace === this.actionResource.metadata.namespace);
    },

    vmUsedVolumeNames() {
      const names = new Set();

      this.namespaceVMs.forEach((vm) => {
        // Collect volume names from spec.template.spec.volumes (both PVC and DataVolume references)
        const volumes = vm.spec?.template?.spec?.volumes || [];

        volumes.forEach((v) => {
          const name = v.persistentVolumeClaim?.claimName || v.dataVolume?.name;

          if (name) {
            names.add(`${ vm.metadata.namespace }/${ name }`);
          }
        });

        // Collect volume names from volumeClaimTemplates annotation
        const templates = parseVolumeClaimTemplates(vm);

        templates.forEach((t) => {
          if (t.metadata?.name) {
            names.add(`${ vm.metadata.namespace }/${ t.metadata.name }`);
          }
        });
      });

      return names;
    },

    targetVolumeOptions() {
      return sortBy(
        this.namespacePVCs
          .filter((pvc) => {
            // Exclude volumes used by any VM (via spec.volumes or volumeClaimTemplates)
            if (this.vmUsedVolumeNames.has(`${ pvc.metadata.namespace }/${ pvc.metadata.name }`)) {
              return false;
            }

            return true;
          })
          .map((pvc) => ({
            label: pvc.metadata.name,
            value: pvc.metadata.name
          })),
        'label'
      );
    },

    disableSave() {
      if (this.isNewTarget) {
        return !this.sourceVolume || !this.targetStorageClassName || !this.targetName || !this.targetSizeGi || this.targetSizeTooSmall;
      }

      return !this.sourceVolume || !this.targetVolume;
    },
  },

  watch: {
    sourceVolume() {
      this.prefillNewTarget();
    },

    targetStorageClassName() {
      this.prefillNewTarget();
    },
  },

  methods: {
    close() {
      this.sourceVolume = '';
      this.targetVolume = '';
      this.targetStorageClassName = '';
      this.targetName = '';
      this.targetNameEdited = false;
      this.targetSizeGi = null;
      this.errors = [];
      this.$emit('close');
    },

    async fetchNewVolumeData() {
      const optional = (p, fallback) => p.catch(() => fallback);
      const [storageClasses, storageProfiles, cdiConfig] = await Promise.all([
        optional(this.$store.dispatch('harvester/findAll', { type: STORAGE_CLASS }), []),
        // users without access to the cluster-scoped CDI objects fall back to defaults
        optional(this.$store.dispatch('harvester/findAll', { type: STORAGE_PROFILE }), []),
        optional(this.$store.dispatch('harvester/find', { type: CDI_CONFIG, id: 'config' }), null),
      ]);

      this.storageClasses = storageClasses || [];
      this.storageProfiles = storageProfiles || [];
      this.cdiConfig = cdiConfig;
    },

    prefillNewTarget() {
      if (!this.sourceVolume || !this.targetStorageClassName) {
        return;
      }

      if (!this.targetNameEdited) {
        this.targetName = defaultTargetName(this.sourceVolume, this.targetStorageClassName, this.namespacePVCs.map((pvc) => pvc.metadata.name));
      }

      this.targetSizeGi = this.targetMinGi || null;
    },

    onTargetNameInput(value) {
      this.targetName = value;
      this.targetNameEdited = true;
    },

    buildTargetPVC() {
      return {
        type:     PVC,
        metadata: {
          name:      this.targetName,
          namespace: this.actionResource.metadata.namespace,
        },
        spec: {
          accessModes:      this.targetClaimProperties.accessModes,
          volumeMode:       this.targetClaimProperties.volumeMode,
          storageClassName: this.targetStorageClassName,
          resources:        { requests: { storage: `${ this.targetSizeGi }Gi` } },
        },
      };
    },

    async createTargetVolume(spec) {
      const pvc = await this.$store.dispatch('harvester/create', spec);

      await pvc.save();

      return pvc;
    },

    /**
     * Whether the VM already uses the target volume for a migration. A failed action request does not prove
     * that the migration never started: the VM update may have succeeded with the response lost.
     */
    async migrationUsesTarget(vm, targetName) {
      const fresh = await this.$store.dispatch('harvester/find', {
        type: HCI.VM,
        id:   vm.id,
        opt:  { force: true }
      });
      const inSpec = (fresh?.spec?.template?.spec?.volumes || []).some((v) => v.persistentVolumeClaim?.claimName === targetName);

      return inSpec || parseVolumeClaimTemplates(fresh).some((entry) => entry.targetVolume === targetName);
    },

    async cleanupTargetVolume(err, vm, pvc) {
      const name = pvc.metadata?.name;

      try {
        // 4xx (except a request timeout) means the server rejected the action, so the migration did not start
        const status = err?._status || err?.response?.status || err?.status;
        const rejected = status >= 400 && status < 500 && status !== 408;

        if (!rejected && await this.migrationUsesTarget(vm, name)) {
          return;
        }

        await pvc.remove();
      } catch (cleanupErr) {
        this['errors'].push(this.t('harvester.modal.storageMigration.cleanupFailed', { name }));
      }
    },

    async apply(buttonDone) {
      if (!this.actionResource) {
        buttonDone(false);

        return;
      }

      if (!this.sourceVolume) {
        const name = this.t('harvester.modal.storageMigration.fields.sourceVolume.label');

        this['errors'] = [this.t('validation.required', { key: name })];
        buttonDone(false);

        return;
      }

      if (!this.isNewTarget && !this.targetVolume) {
        const name = this.t('harvester.modal.storageMigration.fields.targetVolume.label');

        this['errors'] = [this.t('validation.required', { key: name })];
        buttonDone(false);

        return;
      }

      // capture the form now: it stays editable while the target volume is created
      const vm = this.actionResource;
      const sourceVolume = this.sourceVolume;
      const targetSpec = this.isNewTarget ? this.buildTargetPVC() : null;
      let targetVolume = this.targetVolume;
      let createdPVC = null;

      try {
        if (targetSpec) {
          createdPVC = await this.createTargetVolume(targetSpec);
          targetVolume = createdPVC.metadata.name;
        }

        await vm.doAction('storageMigration', { sourceVolume, targetVolume }, {}, false);

        buttonDone(true);
        this.close();
      } catch (err) {
        const error = err?.data || err;

        this['errors'] = exceptionToErrorsArray(error);

        // don't leave an unused volume behind when the migration could not start
        if (createdPVC) {
          await this.cleanupTargetVolume(err, vm, createdPVC);
        }

        buttonDone(false);
      }
    },
  }
};
</script>

<template>
  <Card :show-highlight-border="false">
    <template #title>
      {{ t('harvester.modal.storageMigration.title') }}
    </template>

    <template #body>
      <LabeledSelect
        v-model:value="sourceVolume"
        :label="t('harvester.modal.storageMigration.fields.sourceVolume.label')"
        :placeholder="t('harvester.modal.storageMigration.fields.sourceVolume.placeholder')"
        :options="sourceVolumeOptions"
        class="mb-20"
        required
      />

      <RadioGroup
        v-if="newVolumeEnabled"
        v-model:value="targetMode"
        name="targetMode"
        :label="t('harvester.modal.storageMigration.fields.targetMode.label')"
        :options="targetModeOptions"
        class="mb-20"
      />

      <template v-if="isNewTarget">
        <LabeledSelect
          v-model:value="targetStorageClassName"
          :label="t('harvester.modal.storageMigration.fields.targetStorageClass.label')"
          :placeholder="t('harvester.modal.storageMigration.fields.targetStorageClass.placeholder')"
          :options="storageClassOptions"
          class="mb-20"
          required
        />

        <LabeledInput
          :value="targetName"
          :label="t('harvester.modal.storageMigration.fields.targetName.label')"
          class="mb-20"
          required
          @update:value="onTargetNameInput"
        />

        <UnitInput
          v-model:value="targetSizeGi"
          :label="t('harvester.modal.storageMigration.fields.targetSize.label')"
          :delay="0"
          :min="targetMinGi || 1"
          suffix="Gi"
          class="mb-10"
          required
        />

        <p
          v-if="targetSummary"
          class="text-muted mb-10"
        >
          {{ targetSummary }}
        </p>

        <Banner
          v-if="targetSizeTooSmall"
          color="error"
          :label="t('harvester.modal.storageMigration.fields.targetSize.tooSmall', { minGi: targetMinGi })"
        />
      </template>

      <LabeledSelect
        v-else
        v-model:value="targetVolume"
        :label="t('harvester.modal.storageMigration.fields.targetVolume.label')"
        :placeholder="t('harvester.modal.storageMigration.fields.targetVolume.placeholder')"
        :options="targetVolumeOptions"
        required
      />

      <Banner
        v-for="(err, i) in errors"
        :key="i"
        color="error"
        :label="err"
      />
    </template>

    <template
      #actions
      class="actions"
    >
      <div class="buttons">
        <button
          class="btn role-secondary mr-10"
          @click="close"
        >
          {{ t('generic.cancel') }}
        </button>

        <AsyncButton
          mode="apply"
          :disabled="disableSave"
          @click="apply"
        />
      </div>
    </template>
  </Card>
</template>

<style lang="scss" scoped>
.actions {
  width: 100%;
}

.buttons {
  display: flex;
  justify-content: flex-end;
  width: 100%;
}
</style>
