<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useStore } from 'vuex';
import { Banner } from '@components/Banner';
import { useI18n } from '@shell/composables/useI18n';
import { HCI } from '../types';
import { pendingNewVmRestores } from '../utils/backup';
import HarvesterBackupProgressBar from '../formatters/HarvesterBackupProgressBar';

const REFRESH_INTERVAL = 5000;

const store = useStore();
const { t } = useI18n(store);

const restores = ref([]);
const dismissed = ref([]);

let timer = null;
let unmounted = false;

const items = computed(() => pendingNewVmRestores(restores.value).filter((item) => !store.getters['harvester/byId'](HCI.VM, `${ item.namespace }/${ item.name }`)));
const progressing = computed(() => items.value.filter((item) => !item.error));
const failed = computed(() => items.value.filter((item) => item.error && !dismissed.value.includes(item.id)));

async function read() {
  const schema = store.getters['harvester/schemaFor'](HCI.RESTORE);

  if (!schema?.links?.collection) {
    return null;
  }

  const res = await store.dispatch('harvester/request', { url: schema.links.collection });

  return res?.data || [];
}

async function load() {
  const data = await read().catch(() => null);

  if (unmounted) {
    return;
  }

  if (data) {
    restores.value = data;
  }

  if (progressing.value.length) {
    timer = setTimeout(load, REFRESH_INTERVAL);
  }
}

onMounted(load);

onBeforeUnmount(() => {
  unmounted = true;
  clearTimeout(timer);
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
