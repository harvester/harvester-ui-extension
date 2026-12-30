<script>
import ResourceTable from '@shell/components/ResourceTable';
import MessageLink from '@shell/components/MessageLink';
import { Banner } from '@components/Banner';
import { HCI } from '../types';
import { ADD_ONS } from '../config/harvester-map';

export default {
  name: 'HarvesterEgressGateways',

  components: {
    ResourceTable,
    MessageLink,
    Banner,
  },

  inheritAttrs: false,

  props: {
    schema: {
      type:    Object,
      default: undefined,
    },
  },

  async fetch() {
    if (this.available) {
      await this.$store.dispatch(`${ this.inStore }/findAll`, { type: HCI.VPC_EGRESS_GATEWAY });
    }
  },

  computed: {
    featureEnabled() {
      return this.$store.getters['harvester-common/getFeatureEnabled']('vpcEgressGateway');
    },

    inStore() {
      return this.$store.getters['currentProduct'].inStore;
    },

    hasSchema() {
      return !!this.$store.getters[`${ this.inStore }/schemaFor`](HCI.VPC_EGRESS_GATEWAY);
    },

    available() {
      return this.featureEnabled && this.hasSchema;
    },

    addonLocation() {
      return `${ HCI.ADD_ONS }/kube-system/${ ADD_ONS.KUBEOVN_OPERATOR }?mode=edit`;
    },

    rows() {
      return this.$store.getters[`${ this.inStore }/all`](HCI.VPC_EGRESS_GATEWAY) || [];
    },
  },

  watch: {
    available: {
      immediate: true,
      handler(available) {
        this.$store.dispatch('type-map/configureType', { match: HCI.VPC_EGRESS_GATEWAY, isCreatable: available });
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
  <Banner
    v-else-if="!hasSchema"
    color="warning"
  >
    <MessageLink
      :to="addonLocation"
      prefix-label="harvester.vpc.noAddonEnabled.prefix"
      middle-label="harvester.vpc.noAddonEnabled.middle"
      suffix-label="harvester.vpc.noAddonEnabled.suffix"
    />
  </Banner>
  <ResourceTable
    v-else
    v-bind="$attrs"
    :schema="schema"
    :rows="rows"
    :loading="$fetchState.pending"
  />
</template>
