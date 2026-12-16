<script>
import ResourceTable from '@shell/components/ResourceTable';
import { Banner } from '@components/Banner';
import { HCI } from '../types';

export default {
  name: 'HarvesterEgressGateways',

  components: {
    ResourceTable,
    Banner,
  },

  inheritAttrs: false,

  props: {
    schema: {
      type:     Object,
      required: true,
    },

    rows: {
      type:    Array,
      default: () => [],
    },
  },

  computed: {
    featureEnabled() {
      return this.$store.getters['harvester-common/getFeatureEnabled']('vpcEgressGateway');
    },
  },

  watch: {
    featureEnabled: {
      immediate: true,
      handler(enabled) {
        this.$store.dispatch('type-map/configureType', { match: HCI.VPC_EGRESS_GATEWAY, isCreatable: enabled });
      },
    },
  },
};
</script>

<template>
  <Banner
    v-if="!featureEnabled"
    color="warning"
    :label="t('harvester.egressGateway.unsupported')"
  />
  <ResourceTable
    v-else
    v-bind="$attrs"
    :schema="schema"
    :rows="rows"
  />
</template>
