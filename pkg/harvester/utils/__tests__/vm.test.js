import { reactive } from 'vue';
import {
  getLatestMigration,
  generateAccessCredentialSecretName,
  isAccessCredentialSecretNameTooLong,
  ACCESS_CREDENTIAL_SECRET_NAME_MAX_LENGTH,
  ACCESS_CREDENTIAL_VOLUME_SUFFIX,
} from '../vm';

const migration = (namespace, timestamp, vmiName = 'vm1') => ({
  metadata: { namespace, creationTimestamp: timestamp },
  spec:     { vmiName },
});

describe('getLatestMigration', () => {
  it('should return the newest migration of the VMI in its namespace, regardless of list order', () => {
    const newest = migration('ns1', '2026-01-03T00:00:00Z');
    const list = [
      migration('ns1', '2026-01-01T00:00:00Z'),
      newest,
      migration('ns2', '2026-01-09T00:00:00Z'),
      migration('ns1', '2026-02-01T00:00:00Z', 'vm2'),
    ];

    expect(getLatestMigration(list, 'ns1', 'vm1')).toBe(newest);
  });

  it('should return the first one of several migrations with the same timestamp, as the lookup before the index did', () => {
    const first = { ...migration('ns1', '2026-01-03T00:00:00Z'), id: 'first' };
    const second = { ...migration('ns1', '2026-01-03T00:00:00Z'), id: 'second' };

    expect(getLatestMigration([first, second], 'ns1', 'vm1')).toBe(first);
  });

  it('should return undefined if there is no migration or no VMI name', () => {
    const list = [migration('ns1', '2026-01-01T00:00:00Z')];

    expect(getLatestMigration(list, 'ns2', 'vm1')).toBeUndefined();
    expect(getLatestMigration(list, 'ns1', undefined)).toBeUndefined();
    expect(getLatestMigration([], 'ns1', 'vm1')).toBeUndefined();
  });

  it('should follow changes of a reactive store list', () => {
    const list = reactive([]);
    const first = migration('ns1', '2026-01-01T00:00:00Z');

    expect(getLatestMigration(list, 'ns1', 'vm1')).toBeUndefined();

    list.push(first);
    expect(getLatestMigration(list, 'ns1', 'vm1')).toStrictEqual(first);

    list.push(migration('ns1', '2026-01-02T00:00:00Z'));
    expect(getLatestMigration(list, 'ns1', 'vm1').metadata.creationTimestamp).toBe('2026-01-02T00:00:00Z');

    list.splice(0, 2);
    expect(getLatestMigration(list, 'ns1', 'vm1')).toBeUndefined();
  });
});

describe('generateAccessCredentialSecretName', () => {
  const DNS1123_LABEL = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
  const volumeName = (secretName) => `${ secretName }${ ACCESS_CREDENTIAL_VOLUME_SUFFIX }`;

  it('should return undefined without a prefix', () => {
    expect(generateAccessCredentialSecretName(undefined)).toBeUndefined();
    expect(generateAccessCredentialSecretName('')).toBeUndefined();
  });

  it('should keep the existing <prefix>-<random> format for short names', () => {
    expect(generateAccessCredentialSecretName('my-vm')).toMatch(/^my-vm-[a-z0-9]{5}$/);
  });

  it('should not truncate a 45-character prefix', () => {
    const prefix = 'a'.repeat(45);
    const name = generateAccessCredentialSecretName(prefix);

    expect(name.startsWith(`${ prefix }-`)).toBe(true);
    expect(name).toHaveLength(ACCESS_CREDENTIAL_SECRET_NAME_MAX_LENGTH);
  });

  it('should truncate long VM names so the KubeVirt volume name fits in 63 characters', () => {
    const prefix = 'ci-rke2-3master-3worker-worker-zone1-jl8t5-7d476';
    const name = generateAccessCredentialSecretName(prefix);

    expect(name.length).toBeLessThanOrEqual(ACCESS_CREDENTIAL_SECRET_NAME_MAX_LENGTH);
    expect(name.startsWith(prefix.slice(0, 42))).toBe(true);
    expect(volumeName(name).length).toBeLessThanOrEqual(63);
    expect(volumeName(name)).toMatch(DNS1123_LABEL);
  });

  it('should not leave a double dash when truncation ends on a dash', () => {
    const prefix = `${ 'a'.repeat(44) }-bbbbbbbb`;

    expect(generateAccessCredentialSecretName(prefix)).toMatch(/^a{44}-[a-z0-9]{5}$/);
  });

  it('should replace dots, which are invalid in volume names', () => {
    const name = generateAccessCredentialSecretName('web.example.com');

    expect(name).toMatch(/^web-example-com-[a-z0-9]{5}$/);
    expect(volumeName(name)).toMatch(DNS1123_LABEL);
  });

  it('should always produce a valid volume name', () => {
    for (let len = 1; len <= 253; len += 7) {
      const name = generateAccessCredentialSecretName(`v${ 'x.y-'.repeat(64) }`.slice(0, len));

      expect(volumeName(name).length).toBeLessThanOrEqual(63);
      expect(volumeName(name)).toMatch(DNS1123_LABEL);
    }
  });
});

describe('isAccessCredentialSecretNameTooLong', () => {
  it('should flag names longer than 51 characters only', () => {
    expect(isAccessCredentialSecretNameTooLong(undefined)).toBe(false);
    expect(isAccessCredentialSecretNameTooLong('a'.repeat(51))).toBe(false);
    expect(isAccessCredentialSecretNameTooLong('a'.repeat(52))).toBe(true);
  });
});
