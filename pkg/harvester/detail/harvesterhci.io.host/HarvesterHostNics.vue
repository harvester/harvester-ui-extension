<script>
import SortableTable from '@shell/components/SortableTable';
import { BadgeState } from '@components/BadgeState';
import { Banner } from '@components/Banner';

import { HCI } from '../../types';
import { physicalNics, neighborRows, nicsWithManyNeighbors } from '../../utils/link-neighbors';

const NIC_LINK_MONITOR = 'nic';

export default {
  name: 'HarvesterHostNics',

  components: {
    SortableTable, BadgeState, Banner
  },

  props: {
    node: {
      type:     Object,
      required: true,
    },
  },

  computed: {
    linkMonitors() {
      const inStore = this.$store.getters['currentProduct'].inStore;

      return this.$store.getters[`${ inStore }/all`](HCI.LINK_MONITOR) || [];
    },

    nics() {
      return physicalNics(this.linkMonitors, this.node.id);
    },

    rows() {
      return neighborRows(this.nics);
    },

    noisyNics() {
      return nicsWithManyNeighbors(this.nics);
    },

    discoveryMode() {
      const nicMonitor = this.linkMonitors.find((lm) => lm.id === NIC_LINK_MONITOR);

      return nicMonitor?.spec?.neighborDiscovery?.mode || 'Receive';
    },

    hasSpeed() {
      return this.rows.some((r) => r.speed);
    },

    headers() {
      const headers = [
        {
          name: 'nic', labelKey: 'harvester.host.nics.nic', value: 'nic', sort: ['nic', 'device'], width: 110
        },
        {
          name: 'state', labelKey: 'tableHeaders.state', value: 'state', width: 90
        },
        {
          name: 'mac', labelKey: 'harvester.fields.macAddress', value: 'mac', width: 160
        },
      ];

      if (this.hasSpeed) {
        headers.push({
          name: 'speed', labelKey: 'harvester.host.nics.speed', value: 'speed', width: 100
        });
      }

      return headers.concat([
        {
          name: 'device', labelKey: 'harvester.host.nics.device', value: 'device', sort: ['device', 'nic']
        },
        {
          name: 'port', labelKey: 'harvester.host.nics.port', value: 'port'
        },
        {
          name: 'vlan', labelKey: 'harvester.host.nics.vlan', value: 'vlan', width: 90
        },
        {
          name: 'address', labelKey: 'harvester.host.nics.address', value: 'address'
        },
        {
          name: 'phy', labelKey: 'harvester.host.nics.phy', value: 'phy'
        },
        {
          name: 'protocols', labelKey: 'harvester.host.nics.protocol', value: 'protocols', width: 110
        },
      ]);
    },
  },

  methods: {
    formatSpeed(mbps) {
      const v = Number(mbps);

      if (!v || v < 0) {
        return '';
      }

      return v >= 1000 ? `${ v / 1000 } Gb/s` : `${ v } Mb/s`;
    },
  },
};
</script>

<template>
  <div>
    <p class="text-muted mb-10">
      {{ t('harvester.host.nics.description') }}
    </p>
    <Banner
      v-if="discoveryMode === 'Disabled'"
      color="info"
      :label="t('harvester.host.nics.disabled')"
    />
    <Banner
      v-if="noisyNics.length"
      color="warning"
      :label="t('harvester.host.nics.manyNeighbors', { nics: noisyNics.join(', ') })"
    />
    <SortableTable
      :headers="headers"
      :rows="rows"
      key-field="id"
      default-sort-by="nic"
      group-by="nic"
      :table-actions="false"
      :row-actions="false"
      :search="false"
    >
      <template #group-by="{ group }">
        <div class="group-tab">
          {{ group.key }}
          <span class="text-muted ml-10">{{ t('harvester.host.nics.neighborCount', { count: group.rows[0].count }) }}</span>
        </div>
      </template>
      <template #cell:state="{ row }">
        <BadgeState
          :color="row.state === 'up' ? 'bg-success' : 'bg-error'"
          :label="row.state"
        />
      </template>
      <template #cell:speed="{ row }">
        {{ formatSpeed(row.speed) }}
      </template>
      <template #cell:device="{ row }">
        <span
          v-if="row.device"
          v-clean-tooltip="row.description"
        >{{ row.device }}</span>
        <span
          v-else
          class="text-muted"
        >{{ row.state === 'up' ? t('harvester.host.nics.noNeighbor') : t('harvester.host.nics.linkDown') }}</span>
      </template>
    </SortableTable>
  </div>
</template>
