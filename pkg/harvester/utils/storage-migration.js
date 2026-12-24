// Helpers for creating the target volume of a storage migration.
//
// KubeVirt stores a Filesystem volume as a disk.img file sized to the free space left after the filesystem metadata,
// so a Filesystem target needs room for that overhead on top of the source size. The rule below matches the
// Harvester webhook (MinFilesystemTargetSize in pkg/webhook/resources/virtualmachine/validator.go):
// source * (1 + CDI filesystem overhead of the target storage class) + 64 MiB, rounded up to MiB.

export const VOLUME_MODE_BLOCK = 'Block';
export const VOLUME_MODE_FILESYSTEM = 'Filesystem';

// CDI's default filesystem overhead, used when CDIConfig cannot be read
export const DEFAULT_FILESYSTEM_OVERHEAD = 0.055;

const MI = 1024 * 1024;
const GI = 1024 * MI;
const FILESYSTEM_TARGET_MARGIN = 64 * MI;
const MAX_NAME_LENGTH = 63;

/**
 * The volume mode and access modes CDI prefers for a storage class: the first claim property set of its
 * StorageProfile (spec overrides status). Returns null when the profile has none.
 */
export function preferredClaimProperties(storageProfile) {
  const sets = storageProfile?.spec?.claimPropertySets?.length ? storageProfile.spec.claimPropertySets : storageProfile?.status?.claimPropertySets;
  const first = (sets || []).find((set) => set?.volumeMode || set?.accessModes?.length);

  if (!first) {
    return null;
  }

  return {
    volumeMode:  first.volumeMode || VOLUME_MODE_FILESYSTEM,
    accessModes: first.accessModes?.length ? [...first.accessModes] : ['ReadWriteOnce'],
  };
}

function parseOverhead(value) {
  const n = Number.parseFloat(`${ value }`);

  return Number.isFinite(n) && n >= 0 && n < 1 ? n : null;
}

/**
 * CDI's filesystem overhead for a storage class: the per storage class value, then the global value, then CDI's default.
 */
export function filesystemOverhead(cdiConfig, storageClassName) {
  const fo = cdiConfig?.status?.filesystemOverhead;
  const perClass = storageClassName ? parseOverhead(fo?.storageClass?.[storageClassName]) : null;

  if (perClass !== null) {
    return perClass;
  }

  const global = parseOverhead(fo?.global);

  return global !== null ? global : DEFAULT_FILESYSTEM_OVERHEAD;
}

/**
 * The smallest target volume, in bytes, that can hold a disk of sourceBytes.
 */
export function minTargetBytes(sourceBytes, volumeMode, overhead = DEFAULT_FILESYSTEM_OVERHEAD) {
  if (!sourceBytes || sourceBytes < 0) {
    return 0;
  }

  if (volumeMode === VOLUME_MODE_BLOCK) {
    return sourceBytes;
  }

  return Math.ceil((sourceBytes * (1 + overhead)) / MI) * MI + FILESYSTEM_TARGET_MARGIN;
}

/**
 * The size to prefill, in whole GiB: the minimum rounded up.
 */
export function suggestedTargetGi(minBytes) {
  return minBytes > 0 ? Math.ceil(minBytes / GI) : 0;
}

/**
 * A default name for the target volume, for example "vm-disk-0-netapp-nfs", kept within 63 characters.
 */
export function defaultTargetName(sourceName, storageClassName, existingNames = []) {
  const clean = (s) => `${ s || '' }`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
  const base = clean(`${ sourceName }-${ storageClassName }`).replace(/-+/g, '-').replace(/^-|-$/g, '');
  const taken = new Set(existingNames);
  const fit = (name, suffix = '') => `${ name.slice(0, MAX_NAME_LENGTH - suffix.length).replace(/-$/, '') }${ suffix }`;

  let name = fit(base);
  let i = 1;

  while (taken.has(name)) {
    name = fit(base, `-${ i }`);
    i++;
  }

  return name;
}
