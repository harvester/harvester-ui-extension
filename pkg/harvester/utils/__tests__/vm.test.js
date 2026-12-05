import { reactive } from 'vue';
import {
  getLatestMigration, liveSwapNADType, canLiveSwapNAD, isNADOnlyChange, isVMSpecChanged,
  isInterfaceHotUnpluggable, keepAbsentNICs, keepRemovedNICsAsAbsent, withoutAbsentNICs, nodeMatchesVMScheduling,
  withoutSchedulingFields, migrationTargetCPURules, nodeMatchesCPURules, migrationTargetNodeSelector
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

const nads = [
  { id: 'default/vlan-100', parseConfig: { type: 'bridge' } },
  { id: 'vm-ns/vlan-200', parseConfig: { type: 'bridge' } },
  { id: 'vm-ns/overlay', parseConfig: { type: 'kube-ovn' } },
  { id: 'vm-ns/overlay-2', parseConfig: { type: 'kube-ovn' } },
  { id: 'vm-ns/sriov', parseConfig: { type: 'sriov' } },
  { id: 'harvester-system/mgmt', parseConfig: { type: 'kube-ovn' } },
];

describe('liveSwapNADType', () => {
  it('should look up a namespaced network name as is', () => {
    expect(liveSwapNADType(nads, 'vm-ns/vlan-200', 'other')).toBe('bridge');
    expect(liveSwapNADType(nads, 'vm-ns/overlay', 'other')).toBe('kube-ovn');
  });

  it('should resolve a network name without a namespace in the namespace of the VM', () => {
    expect(liveSwapNADType(nads, 'vlan-200', 'vm-ns')).toBe('bridge');
    expect(liveSwapNADType(nads, 'vlan-100', 'vm-ns')).toBeUndefined();
  });

  it('should fall back to the default namespace only when the VM namespace is unknown', () => {
    expect(liveSwapNADType(nads, 'vlan-100')).toBe('bridge');
  });

  it('should return undefined for other CNI types and for the management network', () => {
    expect(liveSwapNADType(nads, 'vm-ns/sriov', 'vm-ns')).toBeUndefined();
    expect(liveSwapNADType(nads, 'harvester-system/mgmt', 'vm-ns')).toBeUndefined();
  });

  it('should return undefined for an empty or unknown network name', () => {
    expect(liveSwapNADType(nads, '', 'vm-ns')).toBeUndefined();
    expect(liveSwapNADType(nads, 'vm-ns/missing', 'vm-ns')).toBeUndefined();
  });
});

describe('canLiveSwapNAD', () => {
  it('should be true from a bridge network to another bridge network', () => {
    expect(canLiveSwapNAD(nads, 'default/vlan-100', 'vm-ns/vlan-200', 'vm-ns')).toBe(true);
  });

  it('should be true from an overlay network to another overlay network', () => {
    expect(canLiveSwapNAD(nads, 'overlay', 'overlay-2', 'vm-ns')).toBe(true);
  });

  it('should be false between a bridge network and an overlay network', () => {
    expect(canLiveSwapNAD(nads, 'vlan-200', 'overlay', 'vm-ns')).toBe(false);
    expect(canLiveSwapNAD(nads, 'overlay', 'vlan-200', 'vm-ns')).toBe(false);
  });

  it('should be false to or from the management network', () => {
    expect(canLiveSwapNAD(nads, 'harvester-system/mgmt', 'overlay', 'vm-ns')).toBe(false);
    expect(canLiveSwapNAD(nads, 'overlay', 'harvester-system/mgmt', 'vm-ns')).toBe(false);
  });

  it('should be false for other CNI types and unknown networks', () => {
    expect(canLiveSwapNAD(nads, 'sriov', 'sriov', 'vm-ns')).toBe(false);
    expect(canLiveSwapNAD(nads, 'missing', 'other-missing', 'vm-ns')).toBe(false);
  });
});

describe('isNADOnlyChange', () => {
  const vm = (networkName, extra = {}) => ({
    spec: {
      template: {
        spec: {
          networks: [{ name: 'default', pod: {} }, { name: 'nic-1', multus: { networkName } }],
          ...extra,
        }
      }
    }
  });
  // vlan-* stand for bridge NADs and overlay-* for kube-ovn NADs
  const type = (name) => name.split('-')[0];
  const canSwap = (oldName, newName) => type(oldName) === type(newName);

  it('should be true when only the NAD of a bridge network changes to another bridge network', () => {
    expect(isNADOnlyChange(vm('vlan-100'), vm('vlan-200'), canSwap)).toBe(true);
  });

  it('should be true when only the NAD of an overlay network changes to another overlay network', () => {
    expect(isNADOnlyChange(vm('overlay-1'), vm('overlay-2'), canSwap)).toBe(true);
  });

  it('should ignore the bridge binding the form adds next to the managedtap binding of an overlay NIC', () => {
    const iface = {
      binding: { name: 'managedtap' }, macAddress: '86:19:7e:5c:95:ba', model: 'virtio', name: 'nic-1'
    };
    const oldVM = vm('overlay-1', { domain: { devices: { interfaces: [iface] } } });
    const newVM = vm('overlay-2', { domain: { devices: { interfaces: [{ ...iface, bridge: {} }] } } });

    expect(isNADOnlyChange(oldVM, newVM, canSwap)).toBe(true);
  });

  it('should be false when the binding of an interface changes as well', () => {
    const oldVM = vm('overlay-1', { domain: { devices: { interfaces: [{ name: 'nic-1', binding: { name: 'managedtap' } }] } } });
    const newVM = vm('overlay-2', { domain: { devices: { interfaces: [{ name: 'nic-1', bridge: {} }] } } });

    expect(isNADOnlyChange(oldVM, newVM, canSwap)).toBe(false);
  });

  it('should be false when there is no change', () => {
    expect(isNADOnlyChange(vm('vlan-100'), vm('vlan-100'), canSwap)).toBe(false);
  });

  it('should be false when the NAD cannot be swapped live, for example bridge to overlay', () => {
    expect(isNADOnlyChange(vm('vlan-100'), vm('overlay-1'), canSwap)).toBe(false);
  });

  it('should be false when something else changes as well', () => {
    expect(isNADOnlyChange(vm('vlan-100'), vm('vlan-200', { hostname: 'x' }), canSwap)).toBe(false);
  });

  it('should ignore the empty node affinity terms added by the Node Scheduling form', () => {
    const required = {
      nodeSelectorTerms: [{
        matchExpressions: [{
          key: 'network.harvesterhci.io/mgmt', operator: 'In', values: ['true']
        }]
      }]
    };
    const oldVM = vm('vlan-100', { affinity: { nodeAffinity: { requiredDuringSchedulingIgnoredDuringExecution: required } } });
    const newVM = vm('vlan-200', { affinity: { nodeAffinity: { requiredDuringSchedulingIgnoredDuringExecution: required, preferredDuringSchedulingIgnoredDuringExecution: [] } } });

    expect(isNADOnlyChange(oldVM, newVM, canSwap)).toBe(true);

    const preferred = [{
      weight:     1,
      preference: {
        matchExpressions: [{
          key: 'zone', operator: 'In', values: ['a']
        }]
      }
    }];
    const oldPreferredOnly = vm('vlan-100', { affinity: { nodeAffinity: { preferredDuringSchedulingIgnoredDuringExecution: preferred } } });
    const newPreferredOnly = vm('vlan-200', { affinity: { nodeAffinity: { preferredDuringSchedulingIgnoredDuringExecution: preferred, requiredDuringSchedulingIgnoredDuringExecution: { nodeSelectorTerms: [] } } } });

    expect(isNADOnlyChange(oldPreferredOnly, newPreferredOnly, canSwap)).toBe(true);
  });

  it('should be false when a node affinity term is added as well', () => {
    const preferred = [{
      weight:     1,
      preference: {
        matchExpressions: [{
          key: 'zone', operator: 'In', values: ['a']
        }]
      }
    }];
    const newVM = vm('vlan-200', { affinity: { nodeAffinity: { preferredDuringSchedulingIgnoredDuringExecution: preferred } } });

    expect(isNADOnlyChange(vm('vlan-100'), newVM, canSwap)).toBe(false);
  });

  it('should not modify the VMs', () => {
    const oldVM = vm('vlan-100');
    const newVM = vm('vlan-200', { affinity: { nodeAffinity: { preferredDuringSchedulingIgnoredDuringExecution: [] } } });

    isNADOnlyChange(oldVM, newVM, canSwap);

    expect(oldVM.spec.template.spec.networks[1].multus.networkName).toBe('vlan-100');
    expect(newVM.spec.template.spec.networks[1].multus.networkName).toBe('vlan-200');
    expect(newVM.spec.template.spec.affinity.nodeAffinity.preferredDuringSchedulingIgnoredDuringExecution).toStrictEqual([]);
  });
});

describe('isVMSpecChanged', () => {
  const vm = (templateSpec = {}) => ({ spec: { runStrategy: 'Always', template: { spec: { domain: { cpu: { cores: 1 } }, ...templateSpec } } } });
  const emptyAffinity = {
    affinity: {
      nodeAffinity: {
        preferredDuringSchedulingIgnoredDuringExecution: [],
        requiredDuringSchedulingIgnoredDuringExecution:  { nodeSelectorTerms: [] },
      }
    }
  };

  it('ignores the empty node affinity terms added by the form', () => {
    expect(isVMSpecChanged(vm(), vm(emptyAffinity))).toBe(false);
  });

  it('keeps other affinity settings', () => {
    const podAffinity = { affinity: { ...emptyAffinity.affinity, podAffinity: { preferredDuringSchedulingIgnoredDuringExecution: [{ weight: 1 }] } } };

    expect(isVMSpecChanged(vm(), vm(podAffinity))).toBe(true);
  });

  it('detects a real node selector term', () => {
    const required = { affinity: { nodeAffinity: { requiredDuringSchedulingIgnoredDuringExecution: { nodeSelectorTerms: [{ matchExpressions: [{ key: 'a', operator: 'Exists' }] }] } } } };

    expect(isVMSpecChanged(vm(), vm(required))).toBe(true);
  });

  it('detects other spec changes', () => {
    const changed = vm(emptyAffinity);

    changed.spec.template.spec.domain.cpu.cores = 2;
    expect(isVMSpecChanged(vm(), changed)).toBe(true);
  });

  it('does not modify the VMs', () => {
    const newVM = vm(emptyAffinity);

    isVMSpecChanged(vm(), newVM);
    expect(newVM.spec.template.spec.affinity.nodeAffinity.preferredDuringSchedulingIgnoredDuringExecution).toStrictEqual([]);
  });
});

// A VM with the given interfaces, each on a network of the same name
const nicVM = (interfaces) => ({
  metadata: { namespace: 'default' },
  spec:     {
    template: {
      spec: {
        domain:   { devices: { interfaces } },
        networks: interfaces.map((I) => ({ name: I.name, multus: { networkName: `default/${ I.name }` } })),
      }
    }
  }
});
const bridgeNIC = (name, extra = {}) => ({
  name, bridge: {}, model: 'virtio', macAddress: `02:00:00:00:00:0${ name.slice(-1) }`, ...extra
});

describe('isInterfaceHotUnpluggable', () => {
  it('should be true for a bridge NIC with the virtio model or no model', () => {
    expect(isInterfaceHotUnpluggable(bridgeNIC('nic-1'))).toBe(true);
    expect(isInterfaceHotUnpluggable({ name: 'nic-1', bridge: {} })).toBe(true);
  });

  it.each([
    ['masquerade', { name: 'nic-1', masquerade: {} }],
    ['a binding plugin', { name: 'nic-1', binding: { name: 'managedtap' } }],
    ['the e1000 model', bridgeNIC('nic-1', { model: 'e1000' })],
    ['an absent state', bridgeNIC('nic-1', { state: 'absent' })],
  ])('should be false for %s', (_, iface) => {
    expect(isInterfaceHotUnpluggable(iface)).toBe(false);
  });
});

describe('keepAbsentNICs', () => {
  const nic1 = bridgeNIC('nic-1');
  const nic2 = bridgeNIC('nic-2');
  const absent = { ...nic2, state: 'absent' };

  it('should put back a NIC that is still being unplugged, with its network, at its old position', () => {
    const kept = keepAbsentNICs(nicVM([absent, nic1]), nicVM([nic1]));

    expect(kept.interfaces).toStrictEqual([absent, nic1]);
    expect(kept.networks.map((N) => N.name)).toStrictEqual(['nic-2', 'nic-1']);
  });

  it('should not put back NICs that are removed in the form', () => {
    expect(keepAbsentNICs(nicVM([nic1, nic2]), nicVM([nic1]))).toBeUndefined();
  });

  it('should not put back an absent NIC whose name is used again', () => {
    expect(keepAbsentNICs(nicVM([nic1, absent]), nicVM([nic1, nic2]))).toBeUndefined();
  });
});

describe('keepRemovedNICsAsAbsent', () => {
  const nic1 = bridgeNIC('nic-1');
  const nic2 = bridgeNIC('nic-2');
  const nic3 = bridgeNIC('nic-3');

  it('should keep a removed NIC and its network as absent, at its old position', () => {
    const kept = keepRemovedNICsAsAbsent(nicVM([nic1, nic2, nic3]), nicVM([nic1, nic3]));

    expect(kept.interfaces).toStrictEqual([nic1, { ...nic2, state: 'absent' }, nic3]);
    expect(kept.networks.map((N) => N.name)).toStrictEqual(['nic-1', 'nic-2', 'nic-3']);
  });

  it('should keep several removed NICs', () => {
    const kept = keepRemovedNICsAsAbsent(nicVM([nic1, nic2, nic3]), nicVM([nic2]));

    expect(kept.interfaces.map((I) => [I.name, I.state])).toStrictEqual([['nic-1', 'absent'], ['nic-2', undefined], ['nic-3', 'absent']]);
  });

  it('should put back NICs that were already absent as they are', () => {
    const absent = { ...nic2, state: 'absent' };
    const kept = keepRemovedNICsAsAbsent(nicVM([nic1, absent]), nicVM([nic1]));

    expect(kept.interfaces).toStrictEqual([nic1, absent]);
  });

  it('should return undefined when no NIC is removed', () => {
    expect(keepRemovedNICsAsAbsent(nicVM([nic1, nic2]), nicVM([nic1, nic2]))).toBeUndefined();
  });

  it('should return undefined when a removed NIC cannot be hot-unplugged', () => {
    const masq = { name: 'nic-2', masquerade: {} };

    expect(keepRemovedNICsAsAbsent(nicVM([nic1, masq]), nicVM([nic1]))).toBeUndefined();
  });

  it('should return undefined when no NIC would be left', () => {
    expect(keepRemovedNICsAsAbsent(nicVM([nic1]), nicVM([]))).toBeUndefined();
  });

  it('should not modify the VMs', () => {
    const oldVM = nicVM([nic1, nic2]);
    const newVM = nicVM([nic1]);
    const before = [JSON.stringify(oldVM), JSON.stringify(newVM)];

    keepRemovedNICsAsAbsent(oldVM, newVM);

    expect([JSON.stringify(oldVM), JSON.stringify(newVM)]).toStrictEqual(before);
  });
});

describe('withoutAbsentNICs', () => {
  const nic1 = bridgeNIC('nic-1');
  const nic2 = bridgeNIC('nic-2');

  it('should drop the NICs absent in the new VM from both VMs and list the newly absent ones', () => {
    const { oldVM, newVM, unplugged } = withoutAbsentNICs(nicVM([nic1, nic2]), nicVM([nic1, { ...nic2, state: 'absent' }]));

    expect(oldVM.spec).toStrictEqual(nicVM([nic1]).spec);
    expect(newVM.spec).toStrictEqual(nicVM([nic1]).spec);
    expect(unplugged).toStrictEqual(['nic-2']);
  });

  it('should not list NICs that were already absent', () => {
    const absent = { ...nic2, state: 'absent' };

    expect(withoutAbsentNICs(nicVM([nic1, absent]), nicVM([nic1, absent])).unplugged).toStrictEqual([]);
  });

  it('should keep the metadata and leave VMs without absent NICs unchanged', () => {
    const vm = nicVM([nic1, nic2]);
    const { oldVM } = withoutAbsentNICs(vm, vm);

    expect(oldVM.metadata).toBe(vm.metadata);
    expect(oldVM.spec).toStrictEqual(vm.spec);
  });
});

describe('migrationTargetCPURules', () => {
  const vmi = (cpu) => ({ spec: { domain: { cpu } } });
  const pod = (nodeSelector) => ({ spec: { nodeSelector } });
  const node = (labels) => ({ metadata: { labels } });

  it('should keep the KubeVirt node labels of the running pod, not its user rules', () => {
    const rules = migrationTargetCPURules(vmi({ model: 'EPYC-Rome' }), pod({
      'kubevirt.io/schedulable':                'true',
      'cpu-model.node.kubevirt.io/EPYC-Rome':   'true',
      'cpu-feature.node.kubevirt.io/spec-ctrl': 'true',
      zone:                                     'zone1',
      'kubernetes.io/hostname':                 'node-1',
    }), node({}));

    expect(rules.nodeSelector).toStrictEqual({
      'kubevirt.io/schedulable':                'true',
      'cpu-model.node.kubevirt.io/EPYC-Rome':   'true',
      'cpu-feature.node.kubevirt.io/spec-ctrl': 'true',
    });
    expect(rules.rejectLabels).toStrictEqual([]);
  });

  it('should take the CPU model and required features from the VMI when the pod is unknown', () => {
    const rules = migrationTargetCPURules(vmi({ model: 'EPYC-Rome', features: [{ name: 'ssbd' }, { name: 'hle', policy: 'forbid' }] }), undefined, node({}));

    expect(rules.nodeSelector).toStrictEqual({ 'cpu-model.node.kubevirt.io/EPYC-Rome': 'true', 'cpu-feature.node.kubevirt.io/ssbd': 'true' });
    expect(rules.rejectLabels).toStrictEqual(['cpu-feature.node.kubevirt.io/hle']);
  });

  it('should require the host CPU model, its required features and the vendor of the source node for host-model', () => {
    const rules = migrationTargetCPURules(vmi({ model: 'host-model' }), pod({ 'kubevirt.io/schedulable': 'true' }), node({
      'host-model-cpu.node.kubevirt.io/EPYC-Genoa':           'true',
      'host-model-required-features.node.kubevirt.io/svm':    'true',
      'cpu-vendor.node.kubevirt.io/AMD':                      'true',
      'cpu-model.node.kubevirt.io/EPYC-Genoa':                'true',
    }));

    expect(rules.nodeSelector).toStrictEqual({
      'kubevirt.io/schedulable':                         'true',
      'cpu-model-migration.node.kubevirt.io/EPYC-Genoa': 'true',
      'cpu-feature.node.kubevirt.io/svm':                'true',
      'cpu-vendor.node.kubevirt.io/AMD':                 'true',
    });
    expect(rules.rejectLabels).toStrictEqual(['node-labeller.kubevirt.io/obsolete-host-model']);
  });

  it('should keep the host CPU model of an earlier migration for host-model', () => {
    const rules = migrationTargetCPURules(vmi({ model: 'host-model' }), pod({ 'cpu-model-migration.node.kubevirt.io/EPYC-Rome': 'true' }), node({ 'host-model-cpu.node.kubevirt.io/EPYC-Genoa': 'true' }));

    expect(rules.nodeSelector).toStrictEqual({ 'cpu-model-migration.node.kubevirt.io/EPYC-Rome': 'true' });
  });

  it('should match nodes against the rules', () => {
    const rules = { nodeSelector: { 'cpu-model.node.kubevirt.io/EPYC-Rome': 'true' }, rejectLabels: ['cpu-feature.node.kubevirt.io/hle'] };

    expect(nodeMatchesCPURules(node({ 'cpu-model.node.kubevirt.io/EPYC-Rome': 'true' }), rules)).toBe(true);
    expect(nodeMatchesCPURules(node({}), rules)).toBe(false);
    expect(nodeMatchesCPURules(node({ 'cpu-model.node.kubevirt.io/EPYC-Rome': 'true', 'cpu-feature.node.kubevirt.io/hle': 'true' }), rules)).toBe(false);
  });
});

describe('migrationTargetNodeSelector', () => {
  const spec = (nodeSelector) => ({ template: { spec: nodeSelector ? { nodeSelector } : {} } });
  const vmi = (architecture) => ({ spec: architecture ? { architecture } : {} });
  const pod = (nodeSelector) => ({ spec: { nodeSelector } });

  it('should add the cluster-wide node selectors of the KubeVirt configuration', () => {
    expect(migrationTargetNodeSelector(spec({ zone: 'a' }), { clusterWideNodeSelectors: { pool: 'vm' } })).toStrictEqual({ pool: 'vm', zone: 'a' });
  });

  it('should let the node selector of the VM override the cluster-wide ones', () => {
    expect(migrationTargetNodeSelector(spec({ pool: 'gpu' }), { clusterWideNodeSelectors: { pool: 'vm' } })).toStrictEqual({ pool: 'gpu' });
  });

  it('should treat a missing KubeVirt configuration as no cluster-wide node selectors', () => {
    expect(migrationTargetNodeSelector(spec({ zone: 'a' }), { clusterWideNodeSelectors: undefined })).toStrictEqual({ zone: 'a' });
  });

  it('should keep the architecture selector when the running pod has it', () => {
    expect(migrationTargetNodeSelector(spec(), {
      vmi: vmi('AMD64'), launcherPod: pod({ 'kubernetes.io/arch': 'amd64' }), clusterWideNodeSelectors: { pool: 'vm' }
    })).toStrictEqual({ 'kubernetes.io/arch': 'amd64', pool: 'vm' });
  });

  it.each([
    ['the running pod does not have it (cross-architecture virtualization)', vmi('amd64'), pod({})],
    ['the running pod is unknown', vmi('amd64'), undefined],
    ['the VMI has no architecture', vmi(), pod({ 'kubernetes.io/arch': 'amd64' })],
  ])('should not add the architecture selector when %s', (_, vmiArg, launcherPod) => {
    expect(migrationTargetNodeSelector(spec(), { vmi: vmiArg, launcherPod })).toStrictEqual({});
  });

  it('should let the node selector of the VM override the architecture selector', () => {
    expect(migrationTargetNodeSelector(spec({ 'kubernetes.io/arch': 'arm64' }), { vmi: vmi('amd64'), launcherPod: pod({ 'kubernetes.io/arch': 'amd64' }) })).toStrictEqual({ 'kubernetes.io/arch': 'arm64' });
  });
});

describe('nodeMatchesVMScheduling', () => {
  const node = (name, labels = {}) => ({ metadata: { name, labels: { 'kubernetes.io/hostname': name, ...labels } } });
  const spec = ({ nodeSelector, terms } = {}) => ({
    template: {
      spec: {
        ...(nodeSelector ? { nodeSelector } : {}),
        ...(terms ? { affinity: { nodeAffinity: { requiredDuringSchedulingIgnoredDuringExecution: { nodeSelectorTerms: terms } } } } : {}),
      }
    }
  });
  const expr = (key, operator, values) => ({
    key, operator, ...(values ? { values } : {})
  });

  it('should match any node without node selector or required affinity', () => {
    expect(nodeMatchesVMScheduling(node('a'), spec())).toBe(true);
  });

  it('should check the node selector', () => {
    const s = spec({ nodeSelector: { 'kubernetes.io/hostname': 'a' } });

    expect(nodeMatchesVMScheduling(node('a'), s)).toBe(true);
    expect(nodeMatchesVMScheduling(node('b'), s)).toBe(false);
  });

  it.each([
    ['In', [expr('zone', 'In', ['z1', 'z2'])], true],
    ['In without the label', [expr('rack', 'In', ['r1'])], false],
    ['NotIn', [expr('zone', 'NotIn', ['z1'])], false],
    ['NotIn without the label', [expr('rack', 'NotIn', ['r1'])], true],
    ['Exists', [expr('zone', 'Exists')], true],
    ['DoesNotExist', [expr('zone', 'DoesNotExist')], false],
    ['Gt', [expr('cores', 'Gt', ['8'])], true],
    ['Lt', [expr('cores', 'Lt', ['8'])], false],
    ['all requirements of a term', [expr('zone', 'In', ['z1']), expr('cores', 'Lt', ['8'])], false],
  ])('should evaluate %s', (_, matchExpressions, expected) => {
    expect(nodeMatchesVMScheduling(node('a', { zone: 'z1', cores: '16' }), spec({ terms: [{ matchExpressions }] }))).toBe(expected);
  });

  it('should match when any term matches, and never on an empty term', () => {
    const terms = [{ matchExpressions: [expr('zone', 'In', ['z9'])] }, { matchExpressions: [expr('zone', 'In', ['z1'])] }];

    expect(nodeMatchesVMScheduling(node('a', { zone: 'z1' }), spec({ terms }))).toBe(true);
    expect(nodeMatchesVMScheduling(node('a'), spec({ terms: [{}] }))).toBe(false);
  });

  it('should evaluate matchFields on the node name', () => {
    const terms = [{ matchFields: [expr('metadata.name', 'In', ['a'])] }];

    expect(nodeMatchesVMScheduling(node('a'), spec({ terms }))).toBe(true);
    expect(nodeMatchesVMScheduling(node('b'), spec({ terms }))).toBe(false);
  });
});

describe('withoutSchedulingFields', () => {
  const vm = (extra = {}) => ({ metadata: { name: 'vm' }, spec: { template: { spec: { domain: { cpu: { cores: 1 } }, ...extra } } } });

  it('should drop affinity, node selector and tolerations and report a change', () => {
    const { oldVM, newVM, schedulingChanged } = withoutSchedulingFields(vm(), vm({ nodeSelector: { a: 'b' }, tolerations: [{ key: 'k' }] }));

    expect(newVM.spec).toStrictEqual(oldVM.spec);
    expect(schedulingChanged).toBe(true);
  });

  it('should ignore the empty node affinity terms of the Node Scheduling form', () => {
    const empty = vm({ affinity: { nodeAffinity: { preferredDuringSchedulingIgnoredDuringExecution: [] } } });

    expect(withoutSchedulingFields(vm(), empty).schedulingChanged).toBe(false);
  });

  it('should keep other changes', () => {
    const { oldVM, newVM } = withoutSchedulingFields(vm(), vm({ hostname: 'x', nodeSelector: { a: 'b' } }));

    expect(newVM.spec.template.spec.hostname).toBe('x');
    expect(oldVM.spec).not.toStrictEqual(newVM.spec);
  });
});
