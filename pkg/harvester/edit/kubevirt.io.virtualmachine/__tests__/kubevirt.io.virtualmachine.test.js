import { NETWORK_ATTACHMENT } from '@shell/config/types';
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

// The edit page's `this` for the restart check, `canLiveUpdateNADRef` comes from the VM model
function editPage({ canLiveUpdateNADRef = true } = {}) {
  const all = jest.fn((type) => (type === NETWORK_ATTACHMENT ? NADS : []));
  const ctx = {
    value:  { canLiveUpdateNADRef, metadata: { namespace: 'default' } },
    $store: { getters: { 'harvester/all': all }, dispatch: jest.fn() },
  };

  ['_shouldPromptRestart', '_isLiveNetworkChange', '_compareDisksIgnoreStorage'].forEach((name) => {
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

const NODES = ['node-1', 'node-2'].map((name) => ({ metadata: { name, labels: { 'kubernetes.io/hostname': name } } }));

function savePage(cloneVM = nicVM(['nic-1', 'nic-2'])) {
  const ctx = editPage();

  ctx.mode = 'edit';
  ctx.cloneVM = cloneVM;
  jest.spyOn(ctx.$store, 'dispatch').mockImplementation().mockResolvedValue(NODES);
  ['_keepRemovedNICsForLiveUnplug', '_hasMigrationTarget'].forEach((name) => {
    ctx[name] = HarvesterEditVM.methods[name].bind(ctx);
  });

  return ctx;
}

const asValue = (vm, { canLiveUnplugNicOnEdit = true, isRunning = true, migratableNodes = ['node-2'] } = {}) => ({
  ...vm,
  canLiveUnplugNicOnEdit,
  isRunning,
  hasAction: (name) => name === 'findMigratableNodes',
  doAction:  jest.fn().mockResolvedValue({ nodes: migratableNodes }),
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
    ['the backend lists no node the VM can be migrated to', { migratableNodes: [] }],
  ])('should remove the NIC as before when %s', async(_, opts) => {
    const value = asValue(nicVM(['nic-1']), opts);

    await savePage()._keepRemovedNICsForLiveUnplug(value);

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
