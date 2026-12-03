import { randomStr } from '@shell/utils/string';
import { sharedComputed } from './shared-computed';
import { HCI as HCI_ANNOTATIONS } from '@pkg/harvester/config/labels-annotations';

export function parseVolumeClaimTemplates(data) {
  let out = [];

  try {
    out = JSON.parse(data?.metadata?.annotations?.[HCI_ANNOTATIONS.VOLUME_CLAIM_TEMPLATE]) || [];
  } catch (e) {}

  return out;
}

export const EMPTY_IMAGE = 'EMPTY_IMAGE';

// KubeVirt mounts each access credential Secret into virt-launcher as a volume named
// `<secretName>-access-cred` without truncating it (kubevirt/kubevirt#16277). Volume names
// must be DNS-1123 labels (max 63 chars), so the Secret name must leave room for the suffix.
export const ACCESS_CREDENTIAL_VOLUME_SUFFIX = '-access-cred';
export const ACCESS_CREDENTIAL_SECRET_NAME_MAX_LENGTH = 63 - ACCESS_CREDENTIAL_VOLUME_SUFFIX.length;

const ACCESS_CREDENTIAL_RANDOM_SUFFIX_LENGTH = 5;

/**
 * Generate an access credential Secret name `<prefix>-<random>` that is short enough for
 * KubeVirt's `<secretName>-access-cred` volume name to be a valid DNS-1123 label.
 */
export function generateAccessCredentialSecretName(prefix) {
  if (!prefix) {
    return undefined;
  }

  const maxPrefixLength = ACCESS_CREDENTIAL_SECRET_NAME_MAX_LENGTH - ACCESS_CREDENTIAL_RANDOM_SUFFIX_LENGTH - 1;

  // Labels can't contain dots (VM names may), and truncation may leave a trailing '-'.
  const safePrefix = prefix
    .replace(/\./g, '-')
    .slice(0, maxPrefixLength)
    .replace(/-+$/, '');

  return `${ safePrefix || 'vm' }-${ randomStr(ACCESS_CREDENTIAL_RANDOM_SUFFIX_LENGTH).toLowerCase() }`;
}

export function isAccessCredentialSecretNameTooLong(secretName) {
  return !!secretName && secretName.length > ACCESS_CREDENTIAL_SECRET_NAME_MAX_LENGTH;
}

/**
 * Disks and interfaces that take part in the boot sequence, sorted by boot order.
 */
export function getBootDevices(devices = {}) {
  return [...(devices.disks || []), ...(devices.interfaces || [])]
    .filter((device) => !!device.bootOrder)
    .sort((a, b) => a.bootOrder - b.bootOrder);
}

// Index of the migrations (namespace/vmiName -> newest migration), shared by all VMIs. `migrations` must be the store list,
// not a copy. Of two migrations with the same creationTimestamp the first one wins.
function getLatestMigrationIndex(migrations) {
  return sharedComputed(migrations, 'latestMigrationIndex', (list) => {
    const latest = new Map();

    for (const migration of list) {
      const name = migration.spec?.vmiName;

      if (!name) {
        continue;
      }

      const key = `${ migration.metadata?.namespace }/${ name }`;
      const previous = latest.get(key);

      if (!previous || migration.metadata?.creationTimestamp > previous.metadata?.creationTimestamp) {
        latest.set(key, migration);
      }
    }

    return latest;
  });
}

/**
 * The newest migration of a VMI, or undefined if there is none. The caller passes the migrations of its store.
 */
export function getLatestMigration(migrations, namespace, vmiName) {
  if (!vmiName) {
    return undefined;
  }

  return getLatestMigrationIndex(migrations).get(`${ namespace }/${ vmiName }`);
}
