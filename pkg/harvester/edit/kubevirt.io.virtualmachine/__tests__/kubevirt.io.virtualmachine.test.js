import { NETWORK_ATTACHMENT, NODE, POD } from '@shell/config/types';
import { HCI } from '@pkg/harvester/types';
import { HCI as HCI_ANNOTATIONS } from '@pkg/harvester/config/labels-annotations';
import HarvesterEditVM from '../index.vue';

const NADS = [
  { id: 'default/vlan-100', parseConfig: { type: 'bridge' } },
  { id: 'default/vlan-200', parseConfig: { type: 'bridge' } },
  { id: 'default/overlay', parseConfig: { type: 'kube-ovn' } },
  { id: 'default/overlay-2', parseConfig: { type: 'kube-ovn' } },
  { id: 'harvester-system/mgmt', parseConfig: { type: 'kube-ovn' } },
];

// A VM with one NIC per network name, `null` being the pod network
function vm({ networks = ['vlan-100'], cores = 1, disks = [{ metadata: { name: 'disk-0' }, spec: { resources: { requests: { storage: '10Gi' } } } }] } = {}) {
  return {
    metadata: {
      namespace:   'default',
      annotations: { [HCI_ANNOTATIONS.VOLUME_CLAIM_TEMPLATE]: JSON.stringify(disks) },
    },
    spec: {
      template: {
        spec: {
          domain:   { cpu: { cores } },
          networks: networks.map((networkName, i) => (networkName ? { name: `nic-${ i }`, multus: { networkName } } : { name: `nic-${ i }`, pod: {} })),
        }
      }
    }
  };
}

const NODES = ['node-1', 'node-2'].map((name) => ({
  id: name, isMigratable: true, metadata: { name, labels: { 'kubernetes.io/hostname': name } }
}));

// The edit page's `this` for the restart check; `canLiveUpdateNADRef`, `nodeName` and the actions
// come from the VM model. The VM runs on node-1.
function editPage({
  canLiveUpdateNADRef = true, liveNodeScheduling = true, migrate = true, nodes = NODES
} = {}) {
  const all = jest.fn((type) => {
    if (type === NETWORK_ATTACHMENT) return NADS;
    if (type === NODE) return nodes;

    return [];
  });
  const ctx = {
    value: {
      canLiveUpdateNADRef,
      liveNodeSchedulingFeatureEnabled: liveNodeScheduling,
      nodeName:                         'node-1',
      isVMILiveMigratable:              migrate,
      hasAction:                        (name) => migrate && name === 'migrate',
      metadata:                         { namespace: 'default' },
    },
    $store: {
      getters: {
        'harvester/all':  all,
        'harvester/byId': (type, id) => (type === NODE ? nodes.find((N) => N.id === id) : undefined),
      },
      dispatch: jest.fn(),
    },
  };

  [
    '_shouldPromptRestart', '_isLiveNetworkChange', '_compareDisksIgnoreStorage', '_canLiveUpdateScheduling', '_migrationTargets', '_launcherPod',
    '_hasMigrationTarget', '_keepRemovedNICsForLiveUnplug', '_loadLauncherPods', '_loadClusterWideNodeSelectors'
  ].forEach((name) => {
    ctx[name] = HarvesterEditVM.methods[name].bind(ctx);
  });

  return ctx;
}

describe('edit: kubevirt.io.virtualmachine restart prompt', () => {
  it('should not prompt for a restart when only the bridge network of a NIC changes on a live-migratable VM', () => {
    expect(editPage()._shouldPromptRestart(vm(), vm({ networks: ['vlan-200'] }))).toBe(false);
  });

  it('should not prompt for a restart when only the overlay network of a NIC changes on a live-migratable VM', () => {
    expect(editPage()._shouldPromptRestart(vm({ networks: ['overlay'] }), vm({ networks: ['overlay-2'] }))).toBe(false);
  });

  it('should prompt for a restart for the same change when the VM cannot live-update the NAD', () => {
    expect(editPage({ canLiveUpdateNADRef: false })._shouldPromptRestart(vm(), vm({ networks: ['vlan-200'] }))).toBe(true);
  });

  it('should prompt for a restart when another setting changes as well', () => {
    expect(editPage()._shouldPromptRestart(vm(), vm({ networks: ['vlan-200'], cores: 2 }))).toBe(true);
  });

  it('should prompt for a restart when a disk changes as well', () => {
    const newVM = vm({ networks: ['vlan-200'], disks: [{ metadata: { name: 'disk-1' }, spec: {} }] });

    expect(editPage()._shouldPromptRestart(vm(), newVM)).toBe(true);
  });

  it('should not prompt for a restart when only the size of a disk changes', () => {
    const newVM = vm({ disks: [{ metadata: { name: 'disk-0' }, spec: { resources: { requests: { storage: '20Gi' } } } }] });

    expect(editPage()._shouldPromptRestart(vm(), newVM)).toBe(false);
  });

  it.each([
    ['to an overlay network', ['vlan-100'], ['overlay']],
    ['from an overlay network to a bridge network', ['overlay'], ['vlan-100']],
    ['from the management network', ['harvester-system/mgmt'], ['overlay']],
    ['from the pod network', [null], ['vlan-200']],
    ['when a NIC is added', ['vlan-100'], ['vlan-100', 'vlan-200']],
  ])('should prompt for a restart when the network changes %s', (_, oldNetworks, newNetworks) => {
    expect(editPage()._shouldPromptRestart(vm({ networks: oldNetworks }), vm({ networks: newNetworks }))).toBe(true);
  });

  it('should not look at the networks when nothing changed', () => {
    const page = editPage();

    expect(page._shouldPromptRestart(vm(), vm())).toBe(false);
    expect(page.$store.getters['harvester/all']).not.toHaveBeenCalled();
  });
});

// A running VM with bridge NICs nic-1..nic-n, with optional extra changes to its spec
function nicVM(names, { cores = 1, absent = [] } = {}) {
  return {
    metadata: {
      namespace:   'default',
      annotations: { [HCI_ANNOTATIONS.VOLUME_CLAIM_TEMPLATE]: '[]' },
    },
    spec: {
      template: {
        spec: {
          domain: {
            cpu:     { cores },
            devices: {
              interfaces: names.map((name) => ({
                name, bridge: {}, model: 'virtio', macAddress: `02:00:00:00:00:0${ name.slice(-1) }`, ...(absent.includes(name) ? { state: 'absent' } : {})
              }))
            }
          },
          networks: names.map((name) => ({ name, multus: { networkName: name === 'nic-1' ? 'default/vlan-100' : 'default/vlan-200' } })),
        }
      }
    }
  };
}

function savePage(cloneVM = nicVM(['nic-1', 'nic-2']), opts = {}) {
  const ctx = editPage(opts);

  ctx.mode = 'edit';
  ctx.cloneVM = cloneVM;

  return ctx;
}

const asValue = (vm, { canLiveUnplugNicOnEdit = true, isRunning = true } = {}) => ({
  ...vm,
  canLiveUnplugNicOnEdit,
  isRunning,
  hasAction: (name) => name === 'migrate',
});

describe('edit: kubevirt.io.virtualmachine NIC removal', () => {
  it('should save a removed NIC as absent on a running VM that supports NIC hot-unplug', async() => {
    const value = asValue(nicVM(['nic-1']));

    await savePage()._keepRemovedNICsForLiveUnplug(value);

    expect(value.spec.template.spec.domain.devices.interfaces.map((I) => [I.name, I.state])).toStrictEqual([['nic-1', undefined], ['nic-2', 'absent']]);
    expect(value.spec.template.spec.networks.map((N) => N.name)).toStrictEqual(['nic-1', 'nic-2']);
  });

  it('should not prompt for a restart after a NIC was saved as absent', () => {
    const page = savePage();

    expect(page._shouldPromptRestart(nicVM(['nic-1', 'nic-2']), nicVM(['nic-1', 'nic-2'], { absent: ['nic-2'] }))).toBe(false);
  });

  it('should not prompt for a restart when a NIC is unplugged and the network of another NIC is swapped live', () => {
    const page = savePage();
    const newVM = nicVM(['nic-1', 'nic-2'], { absent: ['nic-2'] });

    newVM.spec.template.spec.networks[0].multus.networkName = 'default/vlan-200';

    expect(page._shouldPromptRestart(nicVM(['nic-1', 'nic-2']), newVM)).toBe(false);
  });

  it.each([
    ['the VM is stopped', { isRunning: false }],
    ['the VM does not support NIC hot-unplug', { canLiveUnplugNicOnEdit: false }],
  ])('should remove the NIC as before when %s', async(_, opts) => {
    const value = asValue(nicVM(['nic-1']), opts);

    await savePage()._keepRemovedNICsForLiveUnplug(value);

    expect(value.spec.template.spec.domain.devices.interfaces.map((I) => I.name)).toStrictEqual(['nic-1']);
  });

  it('should remove the NIC as before when no other node can take the VM', async() => {
    const value = asValue(nicVM(['nic-1']));
    const nodes = [NODES[0], { ...NODES[1], isMigratable: false }];

    await savePage(undefined, { nodes })._keepRemovedNICsForLiveUnplug(value);

    expect(value.spec.template.spec.domain.devices.interfaces.map((I) => I.name)).toStrictEqual(['nic-1']);
  });

  it('should remove the NIC as before when the new spec pins the VM to the node it runs on', async() => {
    // the backend still lists node-2 from the running pod, but the new affinity only allows node-1
    const vm = nicVM(['nic-1']);

    vm.spec.template.spec.affinity = {
      nodeAffinity: {
        requiredDuringSchedulingIgnoredDuringExecution: {
          nodeSelectorTerms: [{
            matchExpressions: [{
              key: 'kubernetes.io/hostname', operator: 'In', values: ['node-1']
            }]
          }]
        }
      }
    };
    const value = asValue(vm);

    await savePage()._keepRemovedNICsForLiveUnplug(value);

    expect(value.spec.template.spec.domain.devices.interfaces.map((I) => I.name)).toStrictEqual(['nic-1']);
  });

  it('should remove the NIC as before when another change needs a restart anyway', async() => {
    const value = asValue(nicVM(['nic-1'], { cores: 2 }));
    const page = savePage();

    await page._keepRemovedNICsForLiveUnplug(value);

    expect(value.spec.template.spec.domain.devices.interfaces.map((I) => I.name)).toStrictEqual(['nic-1']);
    expect(page._shouldPromptRestart(page.cloneVM, value)).toBe(true);
  });

  it('should keep a NIC that is still being unplugged when the VM is saved again', async() => {
    const cloneVM = nicVM(['nic-1', 'nic-2'], { absent: ['nic-2'] });
    const value = asValue(nicVM(['nic-1']));
    const page = savePage(cloneVM);

    await page._keepRemovedNICsForLiveUnplug(value);

    expect(value.spec.template.spec.domain.devices.interfaces.map((I) => [I.name, I.state])).toStrictEqual([['nic-1', undefined], ['nic-2', 'absent']]);
    expect(page._shouldPromptRestart(cloneVM, value)).toBe(false);
  });

  it.each([
    ['another change needs a restart', { vm: () => nicVM(['nic-1'], { cores: 2 }) }],
    ['the VM is stopped', { vm: () => nicVM(['nic-1']), opts: { isRunning: false } }],
    ['the backend lists no node the VM can be migrated to', { vm: () => nicVM(['nic-1']), opts: { migratableNodes: [] } }],
  ])('should keep a NIC that is still being unplugged when %s', async(_, { vm, opts }) => {
    const cloneVM = nicVM(['nic-1', 'nic-2'], { absent: ['nic-2'] });
    const value = asValue(vm(), opts);

    await savePage(cloneVM)._keepRemovedNICsForLiveUnplug(value);

    expect(value.spec.template.spec.domain.devices.interfaces.map((I) => [I.name, I.state])).toStrictEqual([['nic-1', undefined], ['nic-2', 'absent']]);
    expect(value.spec.template.spec.networks.map((N) => N.name)).toStrictEqual(['nic-1', 'nic-2']);
  });

  it('should still prompt for a restart when a NIC is removed without being saved as absent', () => {
    expect(savePage()._shouldPromptRestart(nicVM(['nic-1', 'nic-2']), nicVM(['nic-1']))).toBe(true);
  });
});

describe('edit: kubevirt.io.virtualmachine node scheduling change', () => {
  const pinned = (node, extra = {}) => {
    const out = vm(extra);

    out.spec.template.spec.nodeSelector = { 'kubernetes.io/hostname': node };

    return out;
  };

  it('should not prompt for a restart when the VM is pinned to the node it runs on', () => {
    expect(editPage()._shouldPromptRestart(vm(), pinned('node-1'))).toBe(false);
  });

  it('should not prompt for a restart when the VM is pinned to another node it can be migrated to', () => {
    expect(editPage()._shouldPromptRestart(vm(), pinned('node-2'))).toBe(false);
  });

  it('should not prompt for a restart when only tolerations or pod anti-affinity change', () => {
    const newVM = vm();

    newVM.spec.template.spec.tolerations = [{ key: 'example.com/gpu', operator: 'Exists' }];
    newVM.spec.template.spec.affinity = { podAntiAffinity: { preferredDuringSchedulingIgnoredDuringExecution: [] } };

    expect(editPage()._shouldPromptRestart(vm(), newVM)).toBe(false);
  });

  it('should not prompt for a restart when the scheduling and the bridge network of a NIC change', () => {
    expect(editPage()._shouldPromptRestart(vm(), pinned('node-2', { networks: ['vlan-200'] }))).toBe(false);
  });

  it.each([
    ['the target node cannot take VMs', { nodes: [NODES[0], { ...NODES[1], isMigratable: false }] }, 'node-2'],
    ['the VM cannot be live-migrated', { migrate: false }, 'node-2'],
    ['no node matches', {}, 'node-3'],
    ['the cluster does not support it', { liveNodeScheduling: false }, 'node-1'],
  ])('should prompt for a restart when %s', (_, opts, node) => {
    expect(editPage(opts)._shouldPromptRestart(vm(), pinned(node))).toBe(true);
  });

  it('should prompt for a restart when another setting changes as well', () => {
    expect(editPage()._shouldPromptRestart(vm(), pinned('node-1', { cores: 2 }))).toBe(true);
  });

  it('should prompt for a restart when the network of a NIC changes and the VM is pinned to the node it runs on', () => {
    // the NAD swap needs a live migration, which the new node selector does not allow
    expect(editPage()._shouldPromptRestart(vm(), pinned('node-1', { networks: ['vlan-200'] }))).toBe(true);
  });

  describe('rules KubeVirt adds to the migration target pod', () => {
    const labeled = (labels) => [
      NODES[0],
      { ...NODES[1], metadata: { name: 'node-2', labels: { ...NODES[1].metadata.labels, ...labels } } },
    ];
    const runningPod = (nodeSelector) => ({
      metadata: { labels: { 'kubevirt.io/created-by': 'vmi-uid' } }, spec: { nodeName: 'node-1', nodeSelector }, status: { phase: 'Running' }
    });
    const pageWith = ({
      nodes, clusterWideNodeSelectors, architecture, launcherPods = []
    }) => {
      const page = editPage({ nodes });

      page.clusterWideNodeSelectors = clusterWideNodeSelectors;
      page.launcherPods = launcherPods;
      page.value.vmi = {
        metadata: { uid: 'vmi-uid' }, spec: architecture ? { architecture } : {}, status: { nodeName: 'node-1' }
      };

      return page;
    };

    it.each([
      ['the other node matches the cluster-wide node selectors', { pool: 'vm' }, false],
      ['the other node does not match the cluster-wide node selectors', { pool: 'other' }, true],
    ])('should prompt for a restart only when no node matches: %s', (_, labels, restart) => {
      const page = pageWith({ nodes: labeled(labels), clusterWideNodeSelectors: { pool: 'vm' } });

      expect(page._shouldPromptRestart(vm(), pinned('node-2'))).toBe(restart);
    });

    it('should let the node selector of the VM override the cluster-wide node selectors', () => {
      const page = pageWith({ nodes: labeled({ pool: 'gpu' }), clusterWideNodeSelectors: { pool: 'vm' } });
      const newVM = pinned('node-2');

      newVM.spec.template.spec.nodeSelector.pool = 'gpu';

      expect(page._shouldPromptRestart(vm(), newVM)).toBe(false);
    });

    it.each([
      ['the running pod has the architecture selector and the other node has another architecture', { 'kubernetes.io/arch': 'amd64' }, 'arm64', true],
      ['the running pod has the architecture selector and the other node matches it', { 'kubernetes.io/arch': 'amd64' }, 'amd64', false],
      ['the running pod has no architecture selector', {}, 'arm64', false],
    ])('should check the architecture when %s', (_, podSelector, nodeArch, restart) => {
      const page = pageWith({
        nodes: labeled({ 'kubernetes.io/arch': nodeArch }), architecture: 'amd64', launcherPods: [runningPod(podSelector)]
      });

      expect(page._shouldPromptRestart(vm(), pinned('node-2'))).toBe(restart);
    });
  });

  describe('loading the rules', () => {
    const loadingPage = (dispatch, schemas = [POD, HCI.KUBEVIRT]) => {
      const page = editPage();

      page.value.vmi = { metadata: { uid: 'vmi-uid' }, status: { nodeName: 'node-1' } };
      page.$store.getters['harvester/schemaFor'] = (type) => schemas.includes(type);
      jest.spyOn(page.$store, 'dispatch').mockImplementation(dispatch);

      return page;
    };

    it('should load only the virt-launcher pods of the VMI, from its namespace', async() => {
      const pod = { metadata: { labels: { 'kubevirt.io/created-by': 'vmi-uid' } } };
      const other = { metadata: { labels: { 'kubevirt.io/created-by': 'other-uid' } } };
      const page = loadingPage(() => Promise.resolve([pod, other]));

      await page._loadLauncherPods();

      expect(page.$store.dispatch).toHaveBeenCalledTimes(1);
      expect(page.$store.dispatch).toHaveBeenCalledWith('harvester/findMatching', {
        type: POD, selector: 'kubevirt.io/created-by=vmi-uid', namespace: 'default'
      });
      expect(page.launcherPods).toStrictEqual([pod]);
    });

    it('should not load pods when the VMI is unknown', async() => {
      const page = loadingPage(() => Promise.resolve([]));

      page.value.vmi = undefined;
      await page._loadLauncherPods();

      expect(page.$store.dispatch).not.toHaveBeenCalled();
    });

    it('should read the cluster-wide node selectors of the KubeVirt CR', async() => {
      const page = loadingPage(() => Promise.resolve({ spec: { configuration: { developerConfiguration: { nodeSelectors: { pool: 'vm' } } } } }));

      await page._loadClusterWideNodeSelectors();

      expect(page.$store.dispatch).toHaveBeenCalledWith('harvester/find', { type: HCI.KUBEVIRT, id: 'harvester-system/kubevirt' });
      expect(page.clusterWideNodeSelectors).toStrictEqual({ pool: 'vm' });
    });

    it.each([
      ['the KubeVirt CR cannot be read', () => Promise.reject(new Error('forbidden')), undefined],
      ['the KubeVirt CR has no node selectors', () => Promise.resolve({ spec: { configuration: {} } }), undefined],
      ['the user has no access to KubeVirt CRs', () => Promise.resolve({}), [POD]],
    ])('should use no cluster-wide node selectors when %s', async(_, dispatch, schemas) => {
      const page = loadingPage(dispatch, schemas);

      await page._loadClusterWideNodeSelectors();

      expect(page.clusterWideNodeSelectors).toStrictEqual({});
    });
  });

  it.each([
    ['the other node supports the host CPU model', 'EPYC-Genoa', false],
    ['the host CPU model is not supported on the other node', 'Skylake-Server', true],
  ])('should check the host-model CPU when %s', (_, targetModel, restart) => {
    const nodes = [
      { ...NODES[0], metadata: { name: 'node-1', labels: { ...NODES[0].metadata.labels, 'host-model-cpu.node.kubevirt.io/EPYC-Genoa': 'true' } } },
      { ...NODES[1], metadata: { name: 'node-2', labels: { ...NODES[1].metadata.labels, [`cpu-model-migration.node.kubevirt.io/${ targetModel }`]: 'true' } } },
    ];
    const page = editPage({ nodes });

    page.value.vmi = {
      metadata: { uid: 'vmi-uid' }, spec: { domain: { cpu: { model: 'host-model' } } }, status: { nodeName: 'node-1' }
    };

    expect(page._shouldPromptRestart(vm(), pinned('node-2'))).toBe(restart);
  });

  it('should not prompt for a restart when a VM pinned to one node is pinned to another one', () => {
    // Harvester offers no migrate action for a VM with a hostname node selector, but the VMI is
    // live-migratable and the Harvester controller moves it
    const page = editPage();

    page.value.hasAction = () => false;

    expect(page._shouldPromptRestart(pinned('node-1'), pinned('node-2'))).toBe(false);
  });
});

describe('edit: kubevirt.io.virtualmachine node scheduling notice', () => {
  const notice = (opts, nodeSelector) => {
    const ctx = editPage(opts);

    ctx.isEdit = true;
    ctx.value.isRunning = true;
    ctx.t = (key, args) => `${ key } ${ args.node }`;
    ctx.spec = { template: { spec: nodeSelector ? { nodeSelector } : {} } };

    return HarvesterEditVM.computed.liveNodeSchedulingNotice.call(ctx);
  };

  it('should not show a notice while the current node matches', () => {
    expect(notice({}, { 'kubernetes.io/hostname': 'node-1' })).toBeNull();
    expect(notice({})).toBeNull();
  });

  it('should tell that the VM is migrated when another node matches', () => {
    expect(notice({}, { 'kubernetes.io/hostname': 'node-2' })).toStrictEqual({ color: 'info', label: 'harvester.virtualMachine.liveNodeScheduling.migrate node-1' });
  });

  it('should warn when no node the VM can move to matches', () => {
    expect(notice({ migrate: false }, { 'kubernetes.io/hostname': 'node-2' }).color).toBe('warning');
    expect(notice({}, { 'kubernetes.io/hostname': 'node-3' }).color).toBe('warning');
  });

  it('should not show a notice when the cluster does not support live scheduling changes', () => {
    expect(notice({ liveNodeScheduling: false }, { 'kubernetes.io/hostname': 'node-2' })).toBeNull();
  });
});
