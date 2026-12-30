<script>
import LabeledSelect from '@shell/components/form/LabeledSelect.vue';
import { LabeledInput } from '@components/Form/LabeledInput';
import { HCI } from '../../types';
import { DOC } from '../../config/doc-links';
import { MEBIBYTE } from '../../utils/unit';
import isEqual from 'lodash/isEqual';
import { clone } from '@shell/utils/object';

export const hugepagesTHPEnabledMode = [{
  label: 'Always',
  value: 'always',
}, {
  label: 'Madvise',
  value: 'madvise',
}, {
  label: 'Never',
  value: 'never',
}];

export const hugepagesTHPShmemEnabledMode = [{
  label: 'Always',
  value: 'always',
}, {
  label: 'Within Size',
  value: 'within_size',
}, {
  label: 'Advise',
  value: 'advise',
}, {
  label: 'Never',
  value: 'never',
}, {
  label: 'Deny',
  value: 'deny',
}, {
  label: 'Force',
  value: 'force',
}];

export const hugepagesTHPDefragMode = [{
  label: 'Always',
  value: 'always',
}, {
  label: 'Defer',
  value: 'defer',
}, {
  label: 'Defer+Madvise',
  value: 'defer+madvise',
}, {
  label: 'Madvise',
  value: 'madvise',
}, {
  label: 'Never',
  value: 'never'
}];

export default {
  name:       'HarvesterHugepages',
  components: { LabeledSelect, LabeledInput },

  props: {
    node: {
      type:     Object,
      required: true,
    },

    registerBeforeHook: {
      type:     Function,
      required: true,
    },
  },

  computed: {
    docsTransparentHugepagesLink() {
      return DOC.TRANSPARENT_HUGEPAGES;
    },
    docsStaticHugepagesLink() {
      return DOC.STATIC_HUGEPAGES;
    },
    isStaticHugepagesFeatureEnabled() {
      return this.$store.getters['harvester-common/getFeatureEnabled']('staticHugepages');
    },
  },

  methods: {
    async saveHugepages() {
      if (isEqual(this.spec, this.originSpec)) {
        return;
      }

      const prevSpec = this.hugepages['spec'];

      this.hugepages['spec'] = this.spec;

      await this.hugepages.save().catch((reason) => {
        if (reason?.type === 'error') {
          this.$store.dispatch('growl/error', {
            title:   this.t('harvester.notification.title.error'),
            message: reason?.message,
          }, { root: true });

          // restore the old spec, else the value that was rejected persists in the UI
          this.hugepages['spec'] = prevSpec;

          return Promise.reject(new Error('saveHugepages error'));
        }
      });
    },
  },

  async fetch() {
    const inStore = this.$store.getters['currentProduct'].inStore;

    const hash = await this.$store.dispatch(`${ inStore }/findAll`, { type: HCI.HUGEPAGES });

    this.hugepages = hash.find((node) => {
      return node.id === this.node.id;
    });
    this.spec = clone(this.hugepages.spec);
    this.originSpec = clone(this.hugepages.spec);
    this.spec.static = this.spec.static || { hugepages: 0 };
    this.spec.static.hugepages = this.spec.static.hugepages || 0;
  },

  data() {
    return {
      hugepages:  {},
      originSpec: {},
      spec:       { static: {}, transparent: {} },
      hugepagesTHPEnabledMode,
      hugepagesTHPShmemEnabledMode,
      hugepagesTHPDefragMode,
      MEBIBYTE,
    };
  },

  created() {
    this.registerBeforeHook(this.saveHugepages, 'saveHugepages');
  },
};
</script>

<template>
  <div>
    <div>
      <hr class="divider" />
      <h3>
        <t
          k="harvester.host.hugepages.transparent.title"
          :raw="true"
          :url="docsTransparentHugepagesLink"
        />
      </h3>

      <div class="row mb-20">
        <div class="col span-4">
          <LabeledSelect
            v-model:value="spec.transparent.enabled"
            :label="t('harvester.host.hugepages.transparent.enabled')"
            :options="hugepagesTHPEnabledMode"
          />
        </div>
        <div class="col span-4">
          <LabeledSelect
            v-model:value="spec.transparent.shmemEnabled"
            :label="t('harvester.host.hugepages.transparent.shmemEnabled')"
            :options="hugepagesTHPShmemEnabledMode"
          />
        </div>
        <div class="col span-4">
          <LabeledSelect
            v-model:value="spec.transparent.defrag"
            :label="t('harvester.host.hugepages.transparent.defrag')"
            :options="hugepagesTHPDefragMode"
          />
        </div>
      </div>
    </div>

    <div
      v-if="isStaticHugepagesFeatureEnabled"
    >
      <hr class="divider" />
      <h3>
        <t
          k="harvester.host.hugepages.static.title"
          :raw="true"
          :url="docsStaticHugepagesLink"
        />
      </h3>
      <div class="row mb-20">
        <div class="col span-12">
          <LabeledInput
            v-model:value.number="spec.static.hugepages"
            required
            type="integer"
            min="0"
            :label="t('harvester.host.hugepages.static.hugepages', { total: `${spec.static.hugepages * 2}${ MEBIBYTE }` })"
          />
        </div>
      </div>
    </div>
  </div>
</template>
