<script setup>
import { useStore } from 'vuex';
import { useI18n } from '@shell/composables/useI18n';
import ShellPrefs from '@shell/pages/prefs.vue';
import { RcSeparator } from '@components/RcSeparator';
import { RcHeading } from '@components/RcHeading';

const store = useStore();
const { t } = useI18n(store);
</script>

<template>
  <div>
    <ShellPrefs />
    <!-- Standalone only: the local user changes its own password here -->
    <div class="col mt-10 mb-40">
      <RcSeparator />
      <RcHeading
        :size="4"
      >
        {{ t('harvester.auth.password.prefs.label') }}
      </RcHeading>
      <p class="mb-10">
        {{ t('harvester.auth.password.prefs.description') }}
      </p>
      <router-link
        class="btn role-secondary"
        data-testid="prefs__changePassword"
        :to="{ name: 'prefs-password' }"
      >
        {{ t('changePassword.title') }}
      </router-link>
    </div>
  </div>
</template>
