import HarvesterKsmtuned from '../HarvesterKsmtuned.vue';

function mockFetch(spec, reject = false) {
  return {
    t:      (key, args) => (args ? `${ key } ${ JSON.stringify(args) }` : key),
    $store: {
      getters:  { currentProduct: { inStore: 'harvester' } },
      dispatch: jest.fn().mockResolvedValue({
        find() {
          return {
            spec,
            save() {
              // eslint-disable-next-line prefer-promise-reject-errors
              return reject ? Promise.reject({ type: 'error' }) : Promise.resolve();
            },
          };
        }
      })
    }
  };
}

describe('component: HarvesterKsmtuned', () => {
  it('spec and originSpec should be distinct clones of the original ksmtuned spec', async() => {
    const ksmtuned = mockFetch({ run: 'stop' });

    await HarvesterKsmtuned.fetch.call(ksmtuned);
    // The cloning of these values is what ensures Cancel correctly
    // discards unsaved changes.
    expect(ksmtuned.spec).toStrictEqual(ksmtuned.ksmtuned.spec);
    expect(ksmtuned.spec).not.toBe(ksmtuned.ksmtuned.spec);
    expect(ksmtuned.originSpec).toStrictEqual(ksmtuned.ksmtuned.spec);
    expect(ksmtuned.originSpec).not.toBe(ksmtuned.ksmtuned.spec);
    expect(ksmtuned.originSpec).not.toBe(ksmtuned.spec);
  });

  it('successful save should result in updated run value', async() => {
    const ksmtuned = mockFetch({ run: 'stop' });

    await HarvesterKsmtuned.fetch.call(ksmtuned);

    ksmtuned.spec.run = 'run';
    await HarvesterKsmtuned.methods.saveKsmtuned.call(ksmtuned);
    expect(ksmtuned.originSpec.run).toBe('stop');
    expect(ksmtuned.ksmtuned.spec.run).toBe('run');
  });

  it('rejected save should keep previous run value', async() => {
    const ksmtuned = mockFetch({ run: 'stop' }, true);

    await HarvesterKsmtuned.fetch.call(ksmtuned);

    ksmtuned.spec.run = 'run';
    try {
      await HarvesterKsmtuned.methods.saveKsmtuned.call(ksmtuned);
    } catch (e) {
      // eslint-disable-next-line jest/no-conditional-expect
      expect(e.message).toBe('saveKsmtuned error');
    }
    expect(ksmtuned.originSpec.run).toBe('stop');
    expect(ksmtuned.ksmtuned.spec.run).toBe('stop');
  });
});
