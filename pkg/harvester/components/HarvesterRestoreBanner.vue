<script setup>
import { computed, onMounted, ref } from 'vue';
import { useStore } from 'vuex';
import { Banner } from '@components/Banner';
import { useI18n } from '@shell/composables/useI18n';
import { HCI } from '../types';
import { pendingNewVmRestores } from '../utils/backup';
import HarvesterBackupProgressBar from '../formatters/HarvesterBackupProgressBar';

const store = useStore();
const { t } = useI18n(store);

const dismissed = ref([]);

const restores = computed(() => store.getters['harvester/all'](HCI.RESTORE));
const items = computed(() => pendingNewVmRestores(restores.value).filter((item) => !store.getters['harvester/byId'](HCI.VM, `${ item.namespace }/${ item.name }`)));
const progressing = computed(() => items.value.filter((item) => !item.error));
const failed = computed(() => items.value.filter((item) => item.error && !dismissed.value.includes(item.id)));

onMounted(() => {
  if (store.getters['harvester/schemaFor'](HCI.RESTORE)) {
    store.dispatch('harvester/findAll', { type: HCI.RESTORE }).catch(() => null);
  }
});
</script>

<template>
  <div v-if="progressing.length || failed.length">
    <Banner
      v-for="item in progressing"
      :key="item.id"
      color="info"
      role="status"
      data-testid="restore-banner"
    >
      <div class="restore-item">
        <span>
          {{ t('harvester.restore.banner.restoring') }} <b>{{ item.name }}</b>
          <span
            v-if="item.phase"
            class="text-muted"
          > ({{ item.phase }})</span>
        </span>
        <HarvesterBackupProgressBar
          class="restore-progress"
          :value="item.progress"
        />
      </div>
    </Banner>

    <Banner
      v-for="item in failed"
      :key="item.id"
      color="error"
      role="alert"
      closable
      data-testid="restore-banner"
      @close="dismissed.push(item.id)"
    >
      {{ t('harvester.restore.banner.restoring') }} <b>{{ item.name }}</b> {{ t('harvester.restore.banner.failed', { message: item.error }) }}
    </Banner>
  </div>
</template>

<style lang="scss" scoped>
  :deep(.banner) {
    margin: $space-s 0;
  }

  .restore-item {
    display: flex;
    align-items: center;
    gap: 20px;
    width: 100%;

    > span {
      flex: 1;
      min-width: 0;
      overflow-wrap: anywhere;
    }

    .restore-progress {
      flex: 0 0 min(280px, 40%);
    }
  }
</style>
