import { routeRequiresAuthentication } from '@shell/utils/router';

/**
 * Resolve the Harvester username from Vuex getters.
 *
 * Works with both `this.$store.getters` (in components) and
 * `this.$rootGetters` (in Steve models).
 *
 * - In single-product (standalone Harvester) mode, always returns the
 *   default username (`admin`).
 * - Otherwise, falls back to the authenticated user's `username` or `id`.
 */
export function getHarvesterUserName(getters, defaultUserName = 'admin') {
  const isSingleProduct = getters?.['isSingleProduct'];

  if (isSingleProduct) {
    return defaultUserName;
  }

  const user = getHarvesterUser(getters);

  return user?.username || user?.id || defaultUserName;
}

/**
 * Return the authenticated user object from Vuex getters.
 *
 * Works with both `this.$store.getters` (in components) and
 * `this.$rootGetters` (in Steve models).
 */
export function getHarvesterUser(getters) {
  return getters?.['auth/user'];
}

export const LOGIN_URL = '/v1-public/login';
export const FIRST_LOGIN_URL = '/v1-public/firstLogin';
export const SET_PASSWORD_URL = '/v1-public/setPassword';
export const UPDATE_PASSWORD_URL = '/v1-public/updatePassword';

/**
 * The minimum length of a new password. Keep it in step with the server (`util.MinPasswordLength`
 * in harvester/harvester), which rejects shorter ones too.
 */
export const PASSWORD_MIN_LENGTH = 12;

export const PASSWORD_ERRORS = {
  // The session is missing or has expired
  UNAUTHORIZED: 'unauthorized',
  FAILED:       'failed',
};

export const LOGIN_ERRORS = {
  CLIENT:              'client',
  CLIENT_UNAUTHORIZED: 'client_unauthorized',
  SERVER:              'server',
};

/**
 * Log in a local user against the Harvester API.
 *
 * Always uses the local provider (the Rancher dashboard's `local` /
 * `localProvider`), so no provider lookup is needed. The server replies with an HttpOnly `R_SESS=<tokenKey>:<tokenValue>` cookie,
 * which the browser then sends with every following same-origin request.
 *
 * Rejects with one of `LOGIN_ERRORS`, or the server's error message.
 */
export async function harvesterLocalLogin(store, { username, password }) {
  try {
    return await store.dispatch('management/request', {
      url:    LOGIN_URL,
      method: 'post',
      data:   {
        configName:   'local',
        type:         'localProvider',
        description:  'UI session',
        responseType: 'cookie',
        username,
        password,
      },
      redirectUnauthorized: false,
    }, { root: true });
  } catch (err) {
    const status = err?._status;

    if (status === 401) {
      return Promise.reject(LOGIN_ERRORS.CLIENT_UNAUTHORIZED);
    } else if (err?.message) {
      return Promise.reject(err.message);
    } else if (status >= 400 && status <= 499) {
      return Promise.reject(LOGIN_ERRORS.CLIENT);
    }

    return Promise.reject(LOGIN_ERRORS.SERVER);
  }
}

export const STANDALONE_PRINCIPAL_ID = 'local://admin';

/**
 * Standalone only: treat the session as established up front.
 *
 * The Harvester backend checks the `R_SESS` cookie on every request, so the shell's
 * auth guard lookups (`ext.cattle.io.selfuser`, `/v3/principals`) aren't needed -
 * they're Rancher only and 404 here. A request without a valid session gets a 401,
 * which the shell turns into a redirect to the login page.
 *
 * Skipped when the app loads on an auth page (login, logout): a logged in state there
 * makes the shell save user preferences, and that 401 would reload the login page in a loop.
 */
export function initStandaloneSession(store, path = window.location.pathname) {
  const base = process.env.routerBase || '/';

  if (path.startsWith(`${ base }auth/`)) {
    return;
  }

  store.commit('auth/hasAuth', true);
  store.commit('auth/loggedInAs', STANDALONE_PRINCIPAL_ID);
}

export const LOGOUT_URL = '/v1-public/logout';

const RANCHER_LOGOUT = /^(?:https?:\/\/[^/]+)?\/v1\/logout(?:\?|$)/;

/**
 * Standalone only: send the shell's logout to the Harvester endpoint.
 *
 * `auth/logout` posts to Rancher's `/v1/logout`. Rewriting that request keeps the
 * rest of the shell's logout flow (awaiting the call, then going to the login page).
 */
export function routeLogoutToHarvester(store) {
  store.$axios?.onRequest((config) => {
    if (RANCHER_LOGOUT.test(config.url || '')) {
      config.url = LOGOUT_URL;
    }

    return config;
  });
}

const AUTH_PROVIDERS = /^(?:https?:\/\/[^/]+)?\/v1-public\/authproviders(?:\?|$)/;

/**
 * The only auth provider in standalone Harvester, shaped like Rancher's local provider.
 */
export const LOCAL_AUTH_PROVIDER = {
  id:   'local',
  type: 'localProvider',
};

/**
 * Standalone only: answer the shell's auth provider lookups locally.
 *
 * Harvester only has the local provider and no `/v1-public/authproviders` endpoint.
 * The shell header asks for the list on every page and doesn't handle the 404,
 * which shows up as an uncaught error.
 */
export function answerAuthProvidersLocally(store) {
  store.$axios?.onRequest((config) => {
    if (AUTH_PROVIDERS.test(config.url || '')) {
      config.adapter = () => Promise.resolve({
        data:       {
          type: 'collection', resourceType: 'authProvider', data: [{ ...LOCAL_AUTH_PROVIDER }]
        },
        status:     200,
        statusText: 'OK',
        headers:    {},
        config,
        request:    {},
      });
    }

    return config;
  });
}

/**
 * Whether the default admin still has to set its password: `GET /v1-public/firstLogin`
 * returns 200 then, and an error status otherwise.
 */
export async function isFirstLogin(store) {
  try {
    const res = await store.dispatch('management/request', {
      url:                  FIRST_LOGIN_URL,
      method:               'get',
      redirectUnauthorized: false,
    }, { root: true });

    return res?._status === 200;
  } catch (e) {
    return false;
  }
}

/**
 * Whether the browser has a valid session. The `R_SESS` cookie is HttpOnly, so ask the server:
 * any API request needs a session, the user preferences are small.
 *
 * Only a 401 counts as no session, other errors don't block the caller.
 */
export async function hasSession(store) {
  try {
    await store.dispatch('management/request', {
      url:                  SESSION_CHECK_URL,
      method:               'get',
      redirectUnauthorized: false,
    }, { root: true });

    return true;
  } catch (err) {
    return err?._status !== 401;
  }
}

export const SESSION_CHECK_URL = '/v1/userpreferences';

/**
 * The default admin and the password it's created with (`pkg/data/setupadminuser.go` in harvester/harvester).
 * It has to be changed on the first login.
 */
export const DEFAULT_ADMIN = { username: 'admin', password: 'admin' };

/**
 * First login: make sure there's a session to set the password with, like the Rancher dashboard
 * does for Harvester (`tryInitialSetup`). Keeps an existing session, otherwise logs in as the
 * default admin with the default password.
 *
 * Returns false when there's no session and the default password doesn't work.
 */
export async function startFirstLoginSession(store) {
  if (await hasSession(store)) {
    return true;
  }

  try {
    await harvesterLocalLogin(store, DEFAULT_ADMIN);

    return true;
  } catch (e) {
    return false;
  }
}

/**
 * Standalone only: while the default admin has to set its password, send every page that
 * needs a login straight to the setup page, wherever the user lands (e.g. a bookmark, with or
 * without a session). Without a session it logs in with the default password first, and goes
 * to the login page if that doesn't work.
 *
 * Checked once per page load: setting the password reloads the page.
 */
export function redirectFirstLogin(store, router = store.$router) {
  let destination;

  const firstLoginDestination = async() => {
    if (!(await isFirstLogin(store))) {
      return true;
    }

    return (await startFirstLoginSession(store)) ? { name: 'auth-setup' } : { name: 'auth-login' };
  };

  router?.beforeEach((to) => {
    if (!routeRequiresAuthentication(to)) {
      return true;
    }

    if (destination === undefined) {
      destination = firstLoginDestination();
    }

    return destination;
  });
}

/**
 * Post a form encoded body, the password endpoints read their fields with `FormValue`.
 *
 * The endpoints need a session: the server takes the user from the `R_SESS` cookie
 * (it sets `X-User-ID` from the token), so the request doesn't name the user.
 * A 401 is returned to the caller instead of the shell's logout, which does nothing
 * on the setup page (the session isn't marked as logged in on auth pages).
 */
async function postPasswordForm(store, url, fields) {
  try {
    return await store.dispatch('management/request', {
      url,
      method:               'post',
      headers:              { 'content-type': 'application/x-www-form-urlencoded' },
      data:                 new URLSearchParams(fields).toString(),
      redirectUnauthorized: false,
    }, { root: true });
  } catch (err) {
    if (err?._status === 401) {
      return Promise.reject(PASSWORD_ERRORS.UNAUTHORIZED);
    }

    return Promise.reject(err?.message || PASSWORD_ERRORS.FAILED);
  }
}

/**
 * First login: set the default admin's password, no current password needed.
 * The server only allows it while the default admin must change its password.
 */
export function setPassword(store, { password }) {
  return postPasswordForm(store, SET_PASSWORD_URL, { password });
}

/**
 * Change the logged in user's password, the server checks the current one.
 */
export function updatePassword(store, { password, newPassword }) {
  return postPasswordForm(store, UPDATE_PASSWORD_URL, { password, newPassword });
}

/**
 * Check a new password, returns the i18n errors to show (`{ key, args }`).
 *
 * A mismatch is only reported once the confirmation has been typed, and the
 * current password, when given, can't be reused.
 */
export function newPasswordErrors({ password = '', confirm = '', current = '' }) {
  const errors = [];

  if (password && password.length < PASSWORD_MIN_LENGTH) {
    errors.push({ key: 'harvester.auth.password.errors.minLength', args: { min: PASSWORD_MIN_LENGTH } });
  }

  if (confirm && password !== confirm) {
    errors.push({ key: 'changePassword.errors.mismatchedPassword' });
  }

  if (current && password && password === current) {
    errors.push({ key: 'harvester.auth.password.errors.sameAsCurrent' });
  }

  return errors;
}

export function isNewPasswordValid(fields) {
  return !!fields.password && fields.password === fields.confirm && !newPasswordErrors(fields).length;
}
