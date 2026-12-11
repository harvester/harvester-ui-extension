<script setup>
import { computed, onMounted, ref } from 'vue';
import { useStore } from 'vuex';
import { useRouter } from 'vue-router';
import { useI18n } from '@shell/composables/useI18n';
import { getVendor } from '@shell/config/private-label';
import { TIMED_OUT, _FLAGGED } from '@shell/config/query-params';
import BrandImage from '@shell/components/BrandImage';
import AsyncButton from '@shell/components/AsyncButton';
import Loading from '@shell/components/Loading';
import TabTitle from '@shell/components/TabTitle.vue';
import Password from '@shell/components/form/Password';
import { RadioGroup } from '@components/Form/Radio';
import { Banner } from '@components/Banner';
import {
  isFirstLogin, isNewPasswordValid, newPasswordErrors, setPassword, startFirstLoginSession, PASSWORD_ERRORS
} from '../../../utils/auth';

const store = useStore();
const router = useRouter();
const { t } = useI18n(store);

const DEFAULT_USERNAME = 'admin';

const loading = ref(true);
const useRandom = ref(true);
const password = ref('');
const confirm = ref('');
const err = ref('');

const vendor = computed(() => getVendor() || t('harvester.productLabel'));

const logo = computed(() => store.getters['isSingleProduct']?.logo || require('@shell/assets/images/providers/harvester.svg'));

const passwordOptions = computed(() => [
  { label: t('setup.useRandom'), value: true },
  { label: t('setup.useManual'), value: false },
]);

// A random password needs no confirmation
const fields = computed(() => ({ password: password.value, confirm: useRandom.value ? password.value : confirm.value }));

const errorMessages = computed(() => {
  const out = newPasswordErrors(fields.value).map(({ key, args }) => t(key, args));

  if (err.value === PASSWORD_ERRORS.FAILED) {
    out.push(t('changePassword.errors.failedToChange'));
  } else if (err.value) {
    out.push(err.value);
  }

  return out;
});

const canSave = computed(() => isNewPasswordValid(fields.value));

function onModeChange(random) {
  // The random password input generates its own value when it's shown
  password.value = '';
  confirm.value = '';
  useRandom.value = random;
}

// The session has ended, log in again (the login page shows why)
function goToLogin() {
  router.replace({ name: 'auth-login', query: { [TIMED_OUT]: _FLAGGED } });
}

async function save(buttonCb) {
  err.value = '';

  try {
    await setPassword(store, { password: password.value });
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

  // Full page load, so the app boots with the session from the login
  window.location.href = process.env.routerBase || '/';
}

onMounted(async() => {
  // Only for the first login. Setting the password needs a session: without one log in with the
  // default password, and if that doesn't work, on the login page
  if (!(await isFirstLogin(store)) || !(await startFirstLoginSession(store))) {
    router.replace({ name: 'auth-login' });

    return;
  }

  loading.value = false;
});
</script>

<template>
  <Loading
    v-if="loading"
    mode="relative"
  />
  <div
    v-else
    class="main-layout setup"
  >
    <TabTitle
      :show-child="false"
      :breadcrumb="false"
    >
      {{ `${ vendor } - ${ t('setup.setup') }` }}
    </TabTitle>
    <div class="row gutless">
      <div class="col span-6 p-20 setup-panel">
        <img
          class="setup-logo"
          :src="logo"
          :alt="t('login.logoAlt', { vendor })"
        >
        <h1 class="text-center setup-welcome">
          {{ t('setup.welcome', { vendor }) }}
        </h1>
        <form
          class="setup-column mt-20"
          @submit.prevent
        >
          <p
            v-clean-html="t('setup.setPassword', { username: DEFAULT_USERNAME }, true)"
            class="text-center mb-20"
          />

          <!-- For password managers -->
          <input
            type="hidden"
            name="username"
            autocomplete="username"
            :value="DEFAULT_USERNAME"
          >
          <div class="mb-20">
            <RadioGroup
              :value="useRandom"
              data-testid="setup-password-mode"
              name="password-mode"
              :options="passwordOptions"
              @update:value="onModeChange"
            />
          </div>
          <div class="mb-20">
            <Password
              v-if="useRandom"
              v-model:value="password"
              data-testid="setup-password-random"
              :is-random="true"
              :label="t('setup.newPassword')"
            />
            <Password
              v-else
              v-model:value="password"
              data-testid="setup-password"
              autocomplete="new-password"
              :label="t('setup.newPassword')"
              :required="true"
            />
          </div>
          <Password
            v-if="!useRandom"
            v-model:value="confirm"
            data-testid="setup-password-confirm"
            autocomplete="new-password"
            :label="t('setup.confirmPassword')"
            :required="true"
          />
          <div
            class="setup-messages"
            data-testid="setup__messages"
          >
            <Banner
              v-for="message in errorMessages"
              :key="message"
              :label="message"
              color="error"
              role="alert"
            />
          </div>
          <div class="mt-20 text-center">
            <AsyncButton
              class="setup-column__submit"
              data-testid="setup-submit"
              type="submit"
              mode="continue"
              :disabled="!canSave"
              @click="save"
            />
          </div>
        </form>
      </div>
      <BrandImage
        class="col span-6 landscape"
        data-testid="setup-landscape__img"
        file-name="login-landscape.svg"
        alt=""
      />
    </div>
  </div>
</template>

<style lang="scss" scoped>
.setup {
  --setup-column-width: 362px;

  overflow: hidden;

  .row {
    align-items: center;
  }

  .landscape {
    height: 100vh;
    margin: 0;
    object-fit: cover;
  }

  .setup-welcome {
    margin: 0;
  }

  .setup-logo {
    align-self: center;
    max-width: 260px;
    max-height: 60px;
    margin-bottom: 20px;
  }

  .setup-column {
    width: var(--setup-column-width);
    max-width: 100%;
    align-self: center;
  }

  .setup-messages .banner {
    margin: 10px 0 0;
  }

  .setup-column__submit {
    width: 100%;
    justify-content: center;
  }
}

.gutless {
  height: 100vh;

  & > .span-6 {
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    height: 100%;
    place-content: center;
    justify-content: safe center;
  }
}

.setup-panel {
  padding-bottom: 60px;
}
</style>
