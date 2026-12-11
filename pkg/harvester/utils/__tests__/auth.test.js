import {
  answerAuthProvidersLocally, harvesterLocalLogin, hasSession, initStandaloneSession, isFirstLogin, isNewPasswordValid,
  newPasswordErrors, redirectFirstLogin, routeLogoutToHarvester, setPassword, startFirstLoginSession, updatePassword,
  DEFAULT_ADMIN, SESSION_CHECK_URL,
  FIRST_LOGIN_URL, LOCAL_AUTH_PROVIDER, LOGIN_ERRORS, LOGIN_URL, LOGOUT_URL, PASSWORD_ERRORS, PASSWORD_MIN_LENGTH,
  SET_PASSWORD_URL, STANDALONE_PRINCIPAL_ID, UPDATE_PASSWORD_URL
} from '../auth';

describe('harvesterLocalLogin', () => {
  const creds = { username: 'admin', password: 'secret' };

  it('posts the local provider payload to the public login endpoint', async() => {
    const store = { dispatch: jest.fn().mockResolvedValue({ _status: 200 }) };

    await harvesterLocalLogin(store, creds);

    expect(store.dispatch).toHaveBeenCalledWith('management/request', {
      url:    LOGIN_URL,
      method: 'post',
      data:   {
        configName:   'local',
        type:         'localProvider',
        description:  'UI session',
        responseType: 'cookie',
        username:     'admin',
        password:     'secret',
      },
      redirectUnauthorized: false,
    }, { root: true });
  });

  it.each([
    [{ _status: 401 }, LOGIN_ERRORS.CLIENT_UNAUTHORIZED],
    [{ _status: 422, message: 'bad input' }, 'bad input'],
    [{ _status: 403 }, LOGIN_ERRORS.CLIENT],
    [{ _status: 500 }, LOGIN_ERRORS.SERVER],
  ])('maps the error %o to %s', async(err, expected) => {
    const store = { dispatch: jest.fn().mockRejectedValue(err) };

    await expect(harvesterLocalLogin(store, creds)).rejects.toBe(expected);
  });
});

describe('initStandaloneSession', () => {
  it('marks the session as logged in', () => {
    const store = { commit: jest.fn() };

    initStandaloneSession(store, '/harvester/c/local/harvesterhci.io.dashboard');

    expect(store.commit).toHaveBeenCalledWith('auth/hasAuth', true);
    expect(store.commit).toHaveBeenCalledWith('auth/loggedInAs', STANDALONE_PRINCIPAL_ID);
  });

  it.each(['/auth/login', '/auth/logout'])('does nothing on %s', (path) => {
    const store = { commit: jest.fn() };

    initStandaloneSession(store, path);

    expect(store.commit).not.toHaveBeenCalled();
  });
});

describe('routeLogoutToHarvester', () => {
  function interceptor() {
    let fn;
    const store = {
      $axios: {
        onRequest: (f) => {
          fn = f;
        }
      }
    };

    routeLogoutToHarvester(store);

    return (url) => fn({ url }).url;
  }

  it.each([
    '/v1/logout',
    '/v1/logout?all',
    'https://127.0.0.1:8005/v1/logout',
  ])('sends %s to the Harvester logout endpoint', (url) => {
    expect(interceptor()(url)).toBe(LOGOUT_URL);
  });

  it.each([
    '/v1/logouts',
    '/v1/harvester/v1/logout',
    '/v1/management.cattle.io.settings',
  ])('leaves %s alone', (url) => {
    expect(interceptor()(url)).toBe(url);
  });
});

describe('answerAuthProvidersLocally', () => {
  function interceptor() {
    let fn;
    const store = {
      $axios: {
        onRequest: (f) => {
          fn = f;
        }
      }
    };

    answerAuthProvidersLocally(store);

    return (url) => fn({ url });
  }

  it('answers the auth provider list with the local provider, without a request', async() => {
    const config = interceptor()('/v1-public/authproviders?pagesize=100000&exclude=metadata.managedFields');
    const res = await config.adapter(config);

    expect(res.status).toBe(200);
    expect(res.data.data).toStrictEqual([LOCAL_AUTH_PROVIDER]);
  });

  it('leaves other requests alone', () => {
    expect(interceptor()('/v1-public/login').adapter).toBeUndefined();
  });
});

describe('isFirstLogin', () => {
  it('is true when the endpoint returns 200', async() => {
    const store = { dispatch: jest.fn().mockResolvedValue({ _status: 200 }) };

    await expect(isFirstLogin(store)).resolves.toBe(true);
    expect(store.dispatch).toHaveBeenCalledWith('management/request', {
      url: FIRST_LOGIN_URL, method: 'get', redirectUnauthorized: false
    }, { root: true });
  });

  it('is false when the endpoint returns an error', async() => {
    const store = { dispatch: jest.fn().mockRejectedValue({ _status: 500 }) };

    await expect(isFirstLogin(store)).resolves.toBe(false);
  });
});

describe('setPassword and updatePassword', () => {
  const formRequest = (url, data) => ['management/request', {
    url,
    method:               'post',
    headers:              { 'content-type': 'application/x-www-form-urlencoded' },
    data,
    redirectUnauthorized: false,
  }, { root: true }];

  it('posts the new password as a form, the server takes the user from the session', async() => {
    const store = { dispatch: jest.fn().mockResolvedValue({ _status: 200 }) };

    await setPassword(store, { password: 'n3w&pass' });

    expect(store.dispatch).toHaveBeenCalledWith(...formRequest(SET_PASSWORD_URL, 'password=n3w%26pass'));
  });

  it('posts the current and new password as a form', async() => {
    const store = { dispatch: jest.fn().mockResolvedValue({ _status: 200 }) };

    await updatePassword(store, { password: 'old', newPassword: 'new' });

    expect(store.dispatch).toHaveBeenCalledWith(...formRequest(UPDATE_PASSWORD_URL, 'password=old&newPassword=new'));
  });

  it.each([
    [{ _status: 401 }, PASSWORD_ERRORS.UNAUTHORIZED],
    [{ _status: 500, message: 'boom' }, 'boom'],
    [{ _status: 500 }, PASSWORD_ERRORS.FAILED],
  ])('maps the error %o to %s', async(err, expected) => {
    const store = { dispatch: jest.fn().mockRejectedValue(err) };

    await expect(setPassword(store, { password: 'x' })).rejects.toBe(expected);
  });
});

describe('newPasswordErrors', () => {
  const long = 'a'.repeat(PASSWORD_MIN_LENGTH);

  it('accepts a long enough, confirmed password', () => {
    expect(newPasswordErrors({ password: long, confirm: long })).toStrictEqual([]);
    expect(isNewPasswordValid({ password: long, confirm: long })).toBe(true);
  });

  it('rejects a short password', () => {
    expect(newPasswordErrors({ password: 'short' }).map((e) => e.key)).toStrictEqual(['harvester.auth.password.errors.minLength']);
  });

  it('rejects a mismatched confirmation, once typed', () => {
    expect(newPasswordErrors({ password: long })).toStrictEqual([]);
    expect(newPasswordErrors({ password: long, confirm: 'b' }).map((e) => e.key)).toStrictEqual(['changePassword.errors.mismatchedPassword']);
    expect(isNewPasswordValid({ password: long })).toBe(false);
  });

  it('rejects reusing the current password', () => {
    expect(newPasswordErrors({
      password: long, confirm: long, current: long
    }).map((e) => e.key)).toStrictEqual(['harvester.auth.password.errors.sameAsCurrent']);
  });
});

describe('hasSession', () => {
  it('is true when an API request succeeds', async() => {
    const store = { dispatch: jest.fn().mockResolvedValue({ _status: 200 }) };

    await expect(hasSession(store)).resolves.toBe(true);
    expect(store.dispatch).toHaveBeenCalledWith('management/request', {
      url: SESSION_CHECK_URL, method: 'get', redirectUnauthorized: false
    }, { root: true });
  });

  it.each([
    [401, false],
    [500, true],
  ])('is %s -> %s', async(status, expected) => {
    const store = { dispatch: jest.fn().mockRejectedValue({ _status: status }) };

    await expect(hasSession(store)).resolves.toBe(expected);
  });
});

/**
 * A store whose requests are answered by URL: a status per endpoint, 200 resolves, others reject.
 */
const fakeServer = (statuses) => ({
  dispatch: jest.fn((action, { url }) => {
    const status = statuses[url] ?? 404;

    return status === 200 ? Promise.resolve({ _status: 200 }) : Promise.reject({ _status: status }); // eslint-disable-line prefer-promise-reject-errors
  }),
});

const requestedUrls = (store) => store.dispatch.mock.calls.map(([, opt]) => `${ opt.method } ${ opt.url }`);

describe('startFirstLoginSession', () => {
  it('keeps an existing session', async() => {
    const store = fakeServer({ [SESSION_CHECK_URL]: 200 });

    await expect(startFirstLoginSession(store)).resolves.toBe(true);
    expect(requestedUrls(store)).toStrictEqual([`get ${ SESSION_CHECK_URL }`]);
  });

  it('logs in as the default admin with the default password without a session', async() => {
    const store = fakeServer({ [SESSION_CHECK_URL]: 401, [LOGIN_URL]: 200 });

    await expect(startFirstLoginSession(store)).resolves.toBe(true);
    expect(store.dispatch).toHaveBeenLastCalledWith('management/request', expect.objectContaining({ url: LOGIN_URL, data: expect.objectContaining({ username: DEFAULT_ADMIN.username, password: DEFAULT_ADMIN.password }) }), { root: true });
  });

  it('is false when the default password does not work', async() => {
    const store = fakeServer({ [SESSION_CHECK_URL]: 401, [LOGIN_URL]: 401 });

    await expect(startFirstLoginSession(store)).resolves.toBe(false);
  });
});

describe('redirectFirstLogin', () => {
  const authedRoute = { matched: [{ meta: { requiresAuthentication: true } }] };
  const authRoute = { matched: [{ meta: {} }] };

  const setup = (statuses) => {
    let guard;
    const store = {
      ...fakeServer(statuses),
      $router: {
        beforeEach: (f) => {
          guard = f;
        }
      },
    };

    redirectFirstLogin(store);

    return { guard: (to) => guard(to), store };
  };

  it('sends pages that need a login straight to the setup page, with an existing session', async() => {
    const { guard, store } = setup({ [FIRST_LOGIN_URL]: 200, [SESSION_CHECK_URL]: 200 });

    await expect(guard(authedRoute)).resolves.toStrictEqual({ name: 'auth-setup' });
    expect(requestedUrls(store)).not.toContain(`post ${ LOGIN_URL }`);
  });

  it('logs in with the default password first without a session', async() => {
    const { guard, store } = setup({
      [FIRST_LOGIN_URL]: 200, [SESSION_CHECK_URL]: 401, [LOGIN_URL]: 200
    });

    await expect(guard(authedRoute)).resolves.toStrictEqual({ name: 'auth-setup' });
    expect(requestedUrls(store)).toContain(`post ${ LOGIN_URL }`);
  });

  it('goes to the login page when the default password does not work', async() => {
    const { guard } = setup({
      [FIRST_LOGIN_URL]: 200, [SESSION_CHECK_URL]: 401, [LOGIN_URL]: 401
    });

    await expect(guard(authedRoute)).resolves.toStrictEqual({ name: 'auth-login' });
  });

  it('leaves pages alone once the password is set', async() => {
    const { guard, store } = setup({ [FIRST_LOGIN_URL]: 422 });

    await expect(guard(authedRoute)).resolves.toBe(true);
    expect(requestedUrls(store)).toStrictEqual([`get ${ FIRST_LOGIN_URL }`]);
  });

  it('leaves the auth pages alone, without asking the server', async() => {
    const { guard, store } = setup({ [FIRST_LOGIN_URL]: 200 });

    // Answered right away, without waiting for anything
    expect(guard(authRoute)).toBe(true);
    expect(store.dispatch).not.toHaveBeenCalled();
  });

  it('asks the server once per page load', async() => {
    const { guard, store } = setup({ [FIRST_LOGIN_URL]: 422 });

    await guard(authedRoute);
    await guard(authedRoute);

    expect(store.dispatch).toHaveBeenCalledTimes(1);
  });
});
