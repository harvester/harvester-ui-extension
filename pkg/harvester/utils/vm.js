import { isEqual } from 'lodash';
import { clone } from '@shell/utils/object';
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

// CNI types whose NADs can be swapped on a running VM, as long as the old and new NAD share the type
const LIVE_SWAP_NAD_TYPES = ['bridge', 'kube-ovn'];
// The management network NAD is of type kube-ovn too, but it is not a VM network that can be swapped live
const MGMT_NAD_ID = 'harvester-system/mgmt';

/**
 * CNI type of the NAD a multus networkName refers to, if KubeVirt can swap it on a running VM:
 * `bridge` (VLAN / untagged networks) or `kube-ovn` (overlay networks), otherwise undefined.
 * A name without a namespace is resolved in the VM's namespace, as KubeVirt and the Harvester
 * webhook do.
 * @param {Array} nads - NetworkAttachmentDefinitions of the store
 * @param {String} networkName - `<namespace>/<name>` or `<name>`
 * @param {String} vmNamespace
 */
export function liveSwapNADType(nads, networkName, vmNamespace) {
  if (!networkName) return undefined;

  const id = networkName.includes('/') ? networkName : `${ vmNamespace || 'default' }/${ networkName }`;

  if (id === MGMT_NAD_ID) return undefined;

  const type = (nads || []).find((nad) => nad.id === id)?.parseConfig?.type;

  return LIVE_SWAP_NAD_TYPES.includes(type) ? type : undefined;
}

/**
 * Whether a NIC can move from one NAD to another on a running VM without a restart: both NADs
 * must be of the same live-swappable type (bridge to bridge, or overlay to overlay). Bridge to
 * overlay changes the interface binding, which KubeVirt only applies on restart.
 * @param {Array} nads - NetworkAttachmentDefinitions of the store
 * @param {String} oldNetworkName
 * @param {String} newNetworkName
 * @param {String} vmNamespace
 */
export function canLiveSwapNAD(nads, oldNetworkName, newNetworkName, vmNamespace) {
  const oldType = liveSwapNADType(nads, oldNetworkName, vmNamespace);

  return !!oldType && oldType === liveSwapNADType(nads, newNetworkName, vmNamespace);
}

/**
 * Drop the empty node affinity terms that the shell NodeScheduling form adds on load
 * (`preferredDuringSchedulingIgnoredDuringExecution: []` and
 * `requiredDuringSchedulingIgnoredDuringExecution: { nodeSelectorTerms: [] }`), so that opening
 * the Node Scheduling tab doesn't count as a spec change.
 * @param {Object} spec - VM spec, modified in place
 */
function dropEmptyNodeAffinityTerms(spec) {
  const affinity = spec?.template?.spec?.affinity;
  const nodeAffinity = affinity?.nodeAffinity;

  if (!nodeAffinity) return;

  if (Array.isArray(nodeAffinity.preferredDuringSchedulingIgnoredDuringExecution) && !nodeAffinity.preferredDuringSchedulingIgnoredDuringExecution.length) {
    delete nodeAffinity.preferredDuringSchedulingIgnoredDuringExecution;
  }

  const required = nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution;

  if (required && Object.keys(required).length === 1 && Array.isArray(required.nodeSelectorTerms) && !required.nodeSelectorTerms.length) {
    delete nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution;
  }

  if (!Object.keys(nodeAffinity).length) {
    delete affinity.nodeAffinity;
  }

  if (!Object.keys(affinity).length) {
    delete spec.template.spec.affinity;
  }
}

/**
 * Whether the spec of two VMs differs, ignoring the empty node affinity terms that the Node
 * Scheduling form adds on load (see dropEmptyNodeAffinityTerms). Saving a VM without changes, or
 * changing a field and changing it back, is then not a spec change.
 * @param {Object} oldVM
 * @param {Object} newVM
 */
export function isVMSpecChanged(oldVM, newVM) {
  const oldSpec = clone(oldVM?.spec || {});
  const newSpec = clone(newVM?.spec || {});

  dropEmptyNodeAffinityTerms(oldSpec);
  dropEmptyNodeAffinityTerms(newSpec);

  return !isEqual(oldSpec, newSpec);
}

/**
 * Drop the core binding (`bridge`, `masquerade`) of interfaces that use a binding plugin, such as
 * `managedtap` on overlay networks. The form adds `bridge: {}` next to the plugin binding it keeps
 * from the spec, and the webhook removes it again on save, so it is not a real change.
 * @param {Object} spec - VM spec, modified in place
 */
function dropCoreBindingOfPluginInterfaces(spec) {
  (spec?.template?.spec?.domain?.devices?.interfaces || []).forEach((iface) => {
    if (iface.binding) {
      delete iface.bridge;
      delete iface.masquerade;
    }
  });
}

/**
 * Whether the only spec change between two VMs is the multus networkName (NAD) of existing
 * networks, each moved to a NAD of the same type (see canLiveSwapNAD). KubeVirt
 * (LiveUpdateNADRef) applies such a change to a running VM via live migration, so no restart is
 * needed.
 * @param {Object} oldVM
 * @param {Object} newVM
 * @param {Function} canSwap - (oldNetworkName, newNetworkName) => boolean
 */
export function isNADOnlyChange(oldVM, newVM, canSwap) {
  const oldSpec = clone(oldVM?.spec || {});
  const newSpec = clone(newVM?.spec || {});
  const oldNetworks = oldSpec.template?.spec?.networks || [];
  const newNetworks = newSpec.template?.spec?.networks || [];

  if (oldNetworks.length !== newNetworks.length) return false;

  let nadChanged = false;

  for (let i = 0; i < newNetworks.length; i++) {
    const oldNet = oldNetworks[i];
    const newNet = newNetworks[i];

    if (oldNet.name !== newNet.name) return false;

    const oldNAD = oldNet.multus?.networkName;
    const newNAD = newNet.multus?.networkName;

    if (oldNAD === newNAD) continue;
    if (!oldNAD || !newNAD || oldNet.multus?.default || !canSwap(oldNAD, newNAD)) return false;

    nadChanged = true;
    oldNet.multus.networkName = '';
    newNet.multus.networkName = '';
  }

  if (!nadChanged) return false;

  dropEmptyNodeAffinityTerms(oldSpec);
  dropEmptyNodeAffinityTerms(newSpec);
  dropCoreBindingOfPluginInterfaces(oldSpec);
  dropCoreBindingOfPluginInterfaces(newSpec);

  return isEqual(oldSpec, newSpec);
}

const NIC_STATE_ABSENT = 'absent';

/**
 * Whether KubeVirt can hot-unplug an interface from a running VM: bridge binding and virtio
 * model, as the Harvester `removeNic` action requires.
 * @param {Object} iface - VM spec interface
 */
export function isInterfaceHotUnpluggable(iface) {
  return !!iface?.bridge && iface.state !== NIC_STATE_ABSENT && (!iface.model || iface.model === 'virtio');
}

/**
 * Insert items at the index they had in the old list, so the order of the other items is kept.
 * @param {Array} list - new list, modified in place
 * @param {Array} items - { item, index } sorted by index
 */
function insertAtOldIndex(list, items) {
  items.forEach(({ item, index }) => list.splice(Math.min(index, list.length), 0, item));
}

/**
 * The interfaces and networks of `newVM` with the NICs that were already `state: absent` in
 * `oldVM` put back as they are. Those NICs are still being hot-unplugged and are hidden in the
 * form, so they are missing from `newVM`; saving without them would delete them from the spec.
 *
 * Returns undefined when there is nothing to put back.
 * @param {Object} oldVM - VM as loaded in the form
 * @param {Object} newVM - VM to save
 * @returns {{ interfaces: Array, networks: Array }|undefined}
 */
export function keepAbsentNICs(oldVM, newVM) {
  const oldInterfaces = oldVM?.spec?.template?.spec?.domain?.devices?.interfaces || [];
  const oldNetworks = oldVM?.spec?.template?.spec?.networks || [];
  const newInterfaces = newVM?.spec?.template?.spec?.domain?.devices?.interfaces || [];
  const newNetworks = newVM?.spec?.template?.spec?.networks || [];
  const newNames = new Set([...newInterfaces, ...newNetworks].map((I) => I.name));

  const absent = oldInterfaces
    .map((item, index) => ({ item: clone(item), index }))
    .filter(({ item }) => item.state === NIC_STATE_ABSENT && !newNames.has(item.name));

  if (!absent.length) return undefined;

  const absentNames = new Set(absent.map(({ item }) => item.name));
  const absentNetworks = oldNetworks
    .map((item, index) => ({ item: clone(item), index }))
    .filter(({ item }) => absentNames.has(item.name));

  const interfaces = clone(newInterfaces);
  const networks = clone(newNetworks);

  insertAtOldIndex(interfaces, absent);
  insertAtOldIndex(networks, absentNetworks);

  return { interfaces, networks };
}

/**
 * The interfaces and networks of `newVM` with the NICs removed in the form kept as
 * `state: absent`, so that KubeVirt hot-unplugs them with a live migration instead of requiring a
 * restart. KubeVirt removes absent interfaces from the VM spec once the unplug is done. NICs that
 * were already absent are kept as they are.
 *
 * Returns undefined when no NIC was removed, when a removed NIC cannot be hot-unplugged, or when
 * no NIC would be left. NICs that are already absent are hidden in the form, so they count as
 * removed and are put back as they are.
 * @param {Object} oldVM - VM as loaded in the form
 * @param {Object} newVM - VM to save
 * @returns {{ interfaces: Array, networks: Array }|undefined}
 */
export function keepRemovedNICsAsAbsent(oldVM, newVM) {
  const oldInterfaces = oldVM?.spec?.template?.spec?.domain?.devices?.interfaces || [];
  const oldNetworks = oldVM?.spec?.template?.spec?.networks || [];
  const newInterfaces = newVM?.spec?.template?.spec?.domain?.devices?.interfaces || [];
  const newNetworks = newVM?.spec?.template?.spec?.networks || [];
  const newNames = new Set(newInterfaces.map((I) => I.name));

  const removed = oldInterfaces
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => !newNames.has(item.name));

  if (!removed.length) return undefined;

  const toUnplug = removed.filter(({ item }) => item.state !== NIC_STATE_ABSENT);

  if (toUnplug.some(({ item }) => !isInterfaceHotUnpluggable(item))) return undefined;
  if (!newInterfaces.some((I) => I.state !== NIC_STATE_ABSENT)) return undefined;

  const removedNames = new Set(removed.map(({ item }) => item.name));
  const removedNetworks = oldNetworks
    .map((item, index) => ({ item: clone(item), index }))
    .filter(({ item }) => removedNames.has(item.name));

  if (removedNetworks.length !== removed.length) return undefined;

  const interfaces = clone(newInterfaces);
  const networks = clone(newNetworks);

  insertAtOldIndex(interfaces, removed.map(({ item, index }) => ({ item: { ...clone(item), state: NIC_STATE_ABSENT }, index })));
  insertAtOldIndex(networks, removedNetworks);

  return { interfaces, networks };
}

/**
 * Copies of two VMs without the NICs that are absent in the new VM (and their networks), plus
 * the names of the NICs that become absent with this change. Comparing the copies tells whether
 * anything else changed.
 * @param {Object} oldVM
 * @param {Object} newVM
 * @returns {{ oldVM: Object, newVM: Object, unplugged: Array<String> }}
 */
export function withoutAbsentNICs(oldVM, newVM) {
  const newInterfaces = newVM?.spec?.template?.spec?.domain?.devices?.interfaces || [];
  const oldInterfaces = oldVM?.spec?.template?.spec?.domain?.devices?.interfaces || [];
  const absent = new Set(newInterfaces.filter((I) => I.state === NIC_STATE_ABSENT).map((I) => I.name));
  const wasAbsent = new Set(oldInterfaces.filter((I) => I.state === NIC_STATE_ABSENT).map((I) => I.name));

  const strip = (vm) => {
    // only the spec is changed, keep the metadata (for example, the volume claim templates)
    const out = { metadata: vm?.metadata, spec: clone(vm?.spec || {}) };
    const spec = out.spec.template?.spec;

    if (!absent.size || !spec) return out;

    if (spec.domain?.devices?.interfaces) {
      spec.domain.devices.interfaces = spec.domain.devices.interfaces.filter((I) => !absent.has(I.name));
    }
    if (spec.networks) {
      spec.networks = spec.networks.filter((N) => !absent.has(N.name));
    }

    return out;
  };

  return {
    oldVM:     strip(oldVM),
    newVM:     strip(newVM),
    unplugged: [...absent].filter((name) => !wasAbsent.has(name)),
  };
}

/**
 * Whether a label (or field) set matches a node selector requirement, as Kubernetes evaluates it.
 * @param {Object} values - labels of the node, or its fields (`metadata.name`)
 * @param {Object} requirement - { key, operator, values }
 */
function matchesRequirement(values, { key, operator, values: wanted = [] }) {
  const has = Object.prototype.hasOwnProperty.call(values, key);
  const value = values[key];

  switch (operator) {
  case 'In':
    return has && wanted.includes(value);
  case 'NotIn':
    return !has || !wanted.includes(value);
  case 'Exists':
    return has;
  case 'DoesNotExist':
    return !has;
  case 'Gt':
    return has && parseInt(value, 10) > parseInt(wanted[0], 10);
  case 'Lt':
    return has && parseInt(value, 10) < parseInt(wanted[0], 10);
  default:
    return false;
  }
}

/**
 * Whether a node matches the node selector and the required node affinity of a VM spec, which is
 * what the scheduler checks for the target of a live migration. Preferred affinity, taints and
 * tolerations are not checked.
 * @param {Object} node - Node resource
 * @param {Object} vmSpec - VM spec (`spec` of the VirtualMachine)
 */
export function nodeMatchesVMScheduling(node, vmSpec) {
  const spec = vmSpec?.template?.spec || {};
  const labels = node?.metadata?.labels || {};
  const fields = { 'metadata.name': node?.metadata?.name };

  if (Object.entries(spec.nodeSelector || {}).some(([key, value]) => labels[key] !== value)) return false;

  const terms = spec.affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms;

  if (!terms?.length) return true;

  // terms are ORed, the requirements of a term are ANDed, and an empty term matches no node
  return terms.some(({ matchExpressions = [], matchFields = [] }) => {
    if (!matchExpressions.length && !matchFields.length) return false;

    return matchExpressions.every((R) => matchesRequirement(labels, R)) && matchFields.every((R) => matchesRequirement(fields, R));
  });
}

const CPU_MODEL_LABEL = 'cpu-model.node.kubevirt.io/';
const CPU_FEATURE_LABEL = 'cpu-feature.node.kubevirt.io/';
const CPU_VENDOR_LABEL = 'cpu-vendor.node.kubevirt.io/';
const HOST_MODEL_MIGRATION_LABEL = 'cpu-model-migration.node.kubevirt.io/';
const HOST_MODEL_CPU_LABEL = 'host-model-cpu.node.kubevirt.io/';
const HOST_MODEL_REQUIRED_FEATURES_LABEL = 'host-model-required-features.node.kubevirt.io/';
const OBSOLETE_HOST_MODEL_LABEL = 'node-labeller.kubevirt.io/obsolete-host-model';
const CPU_MODE_HOST_MODEL = 'host-model';
const CPU_MODE_HOST_PASSTHROUGH = 'host-passthrough';

// Whether a node label key is one that KubeVirt manages, such as kubevirt.io/schedulable or
// cpu-model.node.kubevirt.io/<model>
function isKubeVirtNodeLabel(key) {
  const [prefix, ...rest] = key.split('/');

  return rest.length > 0 && (prefix === 'kubevirt.io' || prefix.endsWith('.kubevirt.io'));
}

/**
 * Node rules that KubeVirt adds to the migration target pod of a running VMI, on top of the node
 * selector and node affinity of the VM:
 * - the node labels under kubevirt.io domains in the node selector of the running virt-launcher
 *   pod, such as the CPU model and CPU feature labels (from the VMI spec when the pod is unknown);
 * - for the host-model CPU, the host CPU model and its required features of the source node,
 *   unless the pod has them from an earlier migration;
 * - the CPU vendor of the source node, unless the pod has one;
 * - no node with a CPU feature that the VMI forbids or, for the host-model CPU, with an obsolete
 *   host model.
 *
 * User rules of the running pod are not used: they may be older than the VM spec.
 * @param {Object} vmi - running VMI (or an object with the VMI spec)
 * @param {Object} launcherPod - running virt-launcher pod of the VMI, if known
 * @param {Object} sourceNode - node the VMI runs on
 * @returns {{ nodeSelector: Object, rejectLabels: Array }}
 */
export function migrationTargetCPURules(vmi, launcherPod, sourceNode) {
  const cpu = vmi?.spec?.domain?.cpu;
  const model = cpu?.model;
  const features = cpu?.features || [];
  const podNodeSelector = launcherPod?.spec?.nodeSelector;
  const sourceLabels = sourceNode?.metadata?.labels || {};
  const nodeSelector = {};

  if (podNodeSelector) {
    Object.entries(podNodeSelector).forEach(([key, value]) => {
      if (isKubeVirtNodeLabel(key)) nodeSelector[key] = value;
    });
  } else {
    if (model && model !== CPU_MODE_HOST_MODEL && model !== CPU_MODE_HOST_PASSTHROUGH) {
      nodeSelector[`${ CPU_MODEL_LABEL }${ model }`] = 'true';
    }
    features.filter((F) => !F.policy || F.policy === 'require').forEach((F) => {
      nodeSelector[`${ CPU_FEATURE_LABEL }${ F.name }`] = 'true';
    });
  }

  if (model === CPU_MODE_HOST_MODEL && !Object.keys(nodeSelector).some((key) => key.includes(CPU_FEATURE_LABEL) || key.includes(HOST_MODEL_MIGRATION_LABEL))) {
    Object.entries(sourceLabels).forEach(([key, value]) => {
      if (key.startsWith(HOST_MODEL_CPU_LABEL)) {
        nodeSelector[`${ HOST_MODEL_MIGRATION_LABEL }${ key.slice(HOST_MODEL_CPU_LABEL.length) }`] = value;
      } else if (key.startsWith(HOST_MODEL_REQUIRED_FEATURES_LABEL)) {
        nodeSelector[`${ CPU_FEATURE_LABEL }${ key.slice(HOST_MODEL_REQUIRED_FEATURES_LABEL.length) }`] = value;
      }
    });
  }

  if (!Object.keys(nodeSelector).some((key) => key.startsWith(CPU_VENDOR_LABEL))) {
    const vendor = Object.keys(sourceLabels).find((key) => key.startsWith(CPU_VENDOR_LABEL));

    if (vendor) nodeSelector[vendor] = 'true';
  }

  const rejectLabels = features.filter((F) => F.policy === 'forbid').map((F) => `${ CPU_FEATURE_LABEL }${ F.name }`);

  if (!model || model === CPU_MODE_HOST_MODEL) rejectLabels.push(OBSOLETE_HOST_MODEL_LABEL);

  return { nodeSelector, rejectLabels };
}

const ARCH_LABEL = 'kubernetes.io/arch';

/**
 * The node selector of the migration target pod of a running VMI for a VM spec, as KubeVirt renders
 * it: the architecture selector, then the cluster-wide node selectors of the KubeVirt configuration,
 * then the node selector of the VM, each one overriding the previous ones. The architecture
 * selector is kept only when the running virt-launcher pod has it: KubeVirt drops it when
 * cross-architecture virtualization is enabled.
 * @param {Object} vmSpec - VM spec to check
 * @param {Object} options
 * @param {Object} options.vmi - running VMI
 * @param {Object} options.launcherPod - running virt-launcher pod of the VMI, if known
 * @param {Object} options.clusterWideNodeSelectors - `developerConfiguration.nodeSelectors` of the KubeVirt CR
 * @returns {Object} node selector
 */
export function migrationTargetNodeSelector(vmSpec, { vmi, launcherPod, clusterWideNodeSelectors } = {}) {
  const out = {};
  const arch = (vmi?.spec?.architecture || '').toLowerCase();

  if (arch && launcherPod?.spec?.nodeSelector?.[ARCH_LABEL] === arch) out[ARCH_LABEL] = arch;

  return {
    ...out, ...(clusterWideNodeSelectors || {}), ...(vmSpec?.template?.spec?.nodeSelector || {})
  };
}

/**
 * Whether a node matches the rules returned by `migrationTargetCPURules`.
 * @param {Object} node
 * @param {{ nodeSelector: Object, rejectLabels: Array }} rules
 */
export function nodeMatchesCPURules(node, { nodeSelector = {}, rejectLabels = [] } = {}) {
  const labels = node?.metadata?.labels || {};

  return Object.entries(nodeSelector).every(([key, value]) => labels[key] === value) && !rejectLabels.some((key) => key in labels);
}

// VM spec fields that KubeVirt syncs to a running VMI without a restart (vmRolloutStrategy: LiveUpdate)
const SCHEDULING_FIELDS = ['affinity', 'nodeSelector', 'tolerations'];

/**
 * Copies of two VMs without their scheduling fields (affinity, node selector, tolerations), and
 * whether those fields differ. Comparing the copies tells whether anything else changed. The empty
 * node affinity terms that the Node Scheduling form adds on load are ignored.
 * @param {Object} oldVM
 * @param {Object} newVM
 * @returns {{ oldVM: Object, newVM: Object, schedulingChanged: Boolean }}
 */
export function withoutSchedulingFields(oldVM, newVM) {
  const strip = (vm) => {
    const out = { metadata: vm?.metadata, spec: clone(vm?.spec || {}) };
    const spec = out.spec.template?.spec;
    const fields = {};

    if (spec) {
      dropEmptyNodeAffinityTerms(out.spec);
      SCHEDULING_FIELDS.forEach((field) => {
        fields[field] = spec[field];
        delete spec[field];
      });
    }

    return { out, fields };
  };

  const oldStripped = strip(oldVM);
  const newStripped = strip(newVM);

  return {
    oldVM:             oldStripped.out,
    newVM:             newStripped.out,
    schedulingChanged: !isEqual(oldStripped.fields, newStripped.fields),
  };
}
