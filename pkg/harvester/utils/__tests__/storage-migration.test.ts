import {
  DEFAULT_FILESYSTEM_OVERHEAD,
  defaultTargetName,
  filesystemOverhead,
  minTargetBytes,
  preferredClaimProperties,
  suggestedTargetGi,
} from '../storage-migration';

const MI = 1024 * 1024;
const GI = 1024 * MI;

describe('storage migration target helpers', () => {
  describe('preferredClaimProperties', () => {
    it('should use the first claim property set of the profile status', () => {
      const profile = {
        status: {
          claimPropertySets: [
            { accessModes: ['ReadWriteMany'], volumeMode: 'Filesystem' },
            { accessModes: ['ReadWriteOnce'], volumeMode: 'Filesystem' },
          ]
        }
      };

      expect(preferredClaimProperties(profile)).toStrictEqual({ volumeMode: 'Filesystem', accessModes: ['ReadWriteMany'] });
    });

    it('should prefer the claim property sets of the profile spec', () => {
      const profile = {
        spec:   { claimPropertySets: [{ accessModes: ['ReadWriteOnce'], volumeMode: 'Block' }] },
        status: { claimPropertySets: [{ accessModes: ['ReadWriteMany'], volumeMode: 'Filesystem' }] },
      };

      expect(preferredClaimProperties(profile)).toStrictEqual({ volumeMode: 'Block', accessModes: ['ReadWriteOnce'] });
    });

    it('should return null without a profile or claim property sets', () => {
      expect(preferredClaimProperties(undefined)).toBeNull();
      expect(preferredClaimProperties({ status: {} })).toBeNull();
    });
  });

  describe('filesystemOverhead', () => {
    const cdiConfig = { status: { filesystemOverhead: { global: '0.06', storageClass: { 'thin-nfs': '0.01', bad: 'abc' } } } };

    it('should use the storage class value, then the global value', () => {
      expect(filesystemOverhead(cdiConfig, 'thin-nfs')).toBe(0.01);
      expect(filesystemOverhead(cdiConfig, 'netapp-nfs')).toBe(0.06);
      expect(filesystemOverhead(cdiConfig, 'bad')).toBe(0.06);
    });

    it('should fall back to the CDI default without a CDIConfig', () => {
      expect(filesystemOverhead(null, 'netapp-nfs')).toBe(DEFAULT_FILESYSTEM_OVERHEAD);
    });
  });

  describe('minTargetBytes', () => {
    it('should keep the source size for a Block target', () => {
      expect(minTargetBytes(GI, 'Block', 0.06)).toBe(GI);
    });

    it('should add the filesystem overhead and a 64 MiB margin for a Filesystem target, like the webhook', () => {
      expect(minTargetBytes(GI, 'Filesystem', 0.06)).toBe(1150 * MI);
      expect(minTargetBytes(96 * GI, 'Filesystem', 0.06)).toBe(104267 * MI);
    });

    it('should return 0 without a source size', () => {
      expect(minTargetBytes(0, 'Filesystem')).toBe(0);
    });
  });

  it('should round the suggested size up to whole GiB', () => {
    expect(suggestedTargetGi(1150 * MI)).toBe(2);
    expect(suggestedTargetGi(104267 * MI)).toBe(102);
    expect(suggestedTargetGi(GI)).toBe(1);
    expect(suggestedTargetGi(0)).toBe(0);
  });

  describe('defaultTargetName', () => {
    it('should join the source volume and the storage class', () => {
      expect(defaultTargetName('vm-disk-0-abcde', 'netapp-nfs')).toBe('vm-disk-0-abcde-netapp-nfs');
    });

    it('should add a suffix when the name is taken', () => {
      expect(defaultTargetName('vm-disk', 'nfs', ['vm-disk-nfs', 'vm-disk-nfs-1'])).toBe('vm-disk-nfs-2');
    });

    it('should keep the name within 63 characters', () => {
      const name = defaultTargetName('a'.repeat(60), 'storage-class', ['x']);

      expect(name.length).toBeLessThanOrEqual(63);
      expect(name).not.toMatch(/-$/);
    });

    it('should replace characters that are not allowed', () => {
      expect(defaultTargetName('VM_Disk', 'my.sc')).toBe('vm-disk-my-sc');
    });
  });
});
