import HarvesterBackupProgressBar from '../HarvesterBackupProgressBar.vue';

const status = (value) => HarvesterBackupProgressBar.computed.status.call({ value });

describe('formatter: HarvesterBackupProgressBar', () => {
  describe('without a complete flag, like a backup', () => {
    it.each([
      [0, 'starting'],
      [40, 'progress'],
      [100, 'complete'],
    ])('should show %i%% as %s', (percentage, expected) => {
      expect(status({ percentage })).toBe(expected);
    });
  });

  describe('with a complete flag, like a restore', () => {
    it('should not show 100% as complete until the backend says so', () => {
      expect(status({ percentage: 100, complete: false })).toBe('progress');
    });

    it('should show a restore as complete once the backend says so', () => {
      expect(status({ percentage: 100, complete: true })).toBe('complete');
    });

    it.each([0, undefined])('should show a restore at %s as starting', (percentage) => {
      expect(status({ percentage, complete: false })).toBe('starting');
    });

    it('should show a restore in between as progress', () => {
      expect(status({ percentage: 40, complete: false })).toBe('progress');
    });
  });

  it('should be empty without a percentage', () => {
    expect(HarvesterBackupProgressBar.computed.isEmpty.call({ value: {} })).toBe(true);
    expect(HarvesterBackupProgressBar.computed.isEmpty.call({ value: { percentage: 0 } })).toBe(false);
  });
});
