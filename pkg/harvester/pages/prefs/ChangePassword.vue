<script setup>
import { computed, ref } from 'vue';
import { useStore } from 'vuex';
import { useRouter } from 'vue-router';
import { useI18n } from '@shell/composables/useI18n';
import { TIMED_OUT, _FLAGGED } from '@shell/config/query-params';
import AsyncButton from '@shell/components/AsyncButton';
import TabTitle from '@shell/components/TabTitle';
import Password from '@shell/components/form/Password';
import { Banner } from '@components/Banner';
import { isNewPasswordValid, newPasswordErrors, updatePassword, PASSWORD_ERRORS } from '../../utils/auth';

const store = useStore();
const router = useRouter();
const { t } = useI18n(store);

const PREFS_ROUTE = { name: 'prefs' };

const current = ref('');
const password = ref('');
const confirm = ref('');
const err = ref('');

const fields = computed(() => ({
  password: password.value, confirm: confirm.value, current: current.value
}));

const errorMessages = computed(() => {
  const out = newPasswordErrors(fields.value).map(({ key, args }) => t(key, args));

  if (err.value === PASSWORD_ERRORS.FAILED) {
    // The server doesn't say why, a wrong current password is the likely cause
    out.push(t('harvester.auth.password.errors.failedToUpdate'));
  } else if (err.value) {
    out.push(err.value);
  }

  return out;
});

const canSave = computed(() => !!current.value && isNewPasswordValid(fields.value));

// The session has ended, log in again (the login page shows why)
function goToLogin() {
  router.replace({ name: 'auth-login', query: { [TIMED_OUT]: _FLAGGED } });
}

async function save(buttonCb) {
  err.value = '';

  try {
    await updatePassword(store, { password: current.value, newPassword: password.value });
  } catch (e) {
    buttonCb(false);

    if (e === PASSWORD_ERRORS.UNAUTHORIZED) {
      goToLogin();
    } else {
      err.value = typeof e === 'string' ? e : PASSWORD_ERRORS.FAILED;
    }

    return;
  }

  buttonCb(true);
  store.dispatch('growl/success', {
    title:   t('generic.notification.title.succeed'),
    message: t('harvester.auth.password.updated'),
  }, { root: true });
  router.push(PREFS_ROUTE);
}
</script>

<template>
  <div class="change-password">
    <router-link
      class="back-link"
      :to="PREFS_ROUTE"
    >
      <i class="icon icon-chevron-left" />
      {{ t('prefs.title') }}
    </router-link>
    <h1 class="mb-20">
      <TabTitle breadcrumb="vendor-only">
        {{ t('changePassword.title') }}
      </TabTitle>
    </h1>
    <form
      class="change-password__form"
      @submit.prevent
    >
      <Password
        v-model:value="current"
        class="mb-20"
        data-testid="change-password__current"
        autocomplete="current-password"
        :label="t('changePassword.currentPassword.label')"
        :required="true"
      />
      <Password
        v-model:value="password"
        class="mb-20"
        data-testid="change-password__new"
        autocomplete="new-password"
        :label="t('changePassword.userGen.newPassword.label')"
        :required="true"
      />
      <Password
        v-model:value="confirm"
        data-testid="change-password__confirm"
        autocomplete="new-password"
        :label="t('changePassword.userGen.confirmPassword.label')"
        :required="true"
      />
      <div data-testid="change-password__messages">
        <Banner
          v-for="message in errorMessages"
          :key="message"
          :label="message"
          color="error"
          role="alert"
        />
      </div>
      <div class="mt-20">
        <router-link
          class="btn role-secondary mr-10"
          :to="PREFS_ROUTE"
        >
          {{ t('generic.cancel') }}
        </router-link>
        <AsyncButton
          data-testid="change-password__save"
          type="submit"
          mode="apply"
          :disabled="!canSave"
          @click="save"
        />
      </div>
    </form>
  </div>
</template>

<style lang="scss" scoped>
.change-password {
  .back-link {
    display: inline-flex;
    align-items: center;
    margin-bottom: 10px;
  }

  &__form {
    max-width: 500px;

    .banner {
      margin: 10px 0 0;
    }
  }
}
</style>
