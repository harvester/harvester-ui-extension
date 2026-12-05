import {
  physicalNics, mergeNeighbors, neighborRows, nicsWithManyNeighbors, formatPort
} from '../link-neighbors';

const mikrotikLLDP = {
  protocol: 'lldp', chassisID: 'd0:ea:11:5d:d8:2c', systemName: 'MikroTik', portID: 'ether1', portDescription: 'ether1', managementAddresses: ['10.0.0.6'],
};
const mikrotikCDP = {
  protocol: 'cdp', chassisID: 'MikroTik', systemName: 'MikroTik', portID: 'ether1', managementAddresses: ['10.0.0.6'], vlan: 1,
};
const spark = {
  protocol: 'lldp', chassisID: '4c:bb:47:2d:69:c8', systemName: 'nvidia-spark-2', portID: '4c:bb:47:2d:69:c8', portDescription: 'enP7s7',
};

const linkMonitors = [
  {
    status: {
      linkStatus: {
        n1: [{ name: 'mgmt-bo', type: 'bond' }, { name: 'mgmt-br', type: 'bridge' }],
        n2: [{ name: 'eno9', type: 'device' }],
      }
    }
  },
  {
    status: {
      linkStatus: {
        n1: [
          {
            name: 'eno2', type: 'device', state: 'down', mac: 'aa'
          },
          {
            name: 'eno1', type: 'device', state: 'up', mac: 'bb', neighbors: [mikrotikLLDP, mikrotikCDP]
          },
        ]
      }
    }
  },
];

describe('link neighbors', () => {
  it('collects only the physical NICs of the node, sorted', () => {
    expect(physicalNics(linkMonitors, 'n1').map((n) => n.name)).toStrictEqual(['eno1', 'eno2']);
    expect(physicalNics(linkMonitors, 'missing')).toStrictEqual([]);
  });

  it('merges the LLDP and CDP entries of one switch port', () => {
    const merged = mergeNeighbors([mikrotikLLDP, mikrotikCDP]);

    expect(merged).toHaveLength(1);
    expect(merged[0].protocols).toStrictEqual(['CDP', 'LLDP']);
    expect(merged[0].vlan).toBe(1);
    expect(merged[0].managementAddresses).toStrictEqual(['10.0.0.6']);
  });

  it('keeps neighbors with the same name and port but different chassis IDs apart', () => {
    const otherLLDP = {
      ...mikrotikLLDP, chassisID: 'd0:ea:11:00:00:01', managementAddresses: ['192.168.88.1'],
    };
    const merged = mergeNeighbors([mikrotikLLDP, otherLLDP]);

    expect(merged).toHaveLength(2);
    expect(merged.map((m) => m.managementAddresses)).toStrictEqual([['10.0.0.6'], ['192.168.88.1']]);
    expect(nicsWithManyNeighbors([{ name: 'eno1', neighbors: [mikrotikLLDP, otherLLDP] }])).toStrictEqual(['eno1']);

    const rows = neighborRows([{ name: 'eno1', neighbors: [mikrotikLLDP, otherLLDP] }]);

    expect(new Set(rows.map((r) => r.id)).size).toBe(2);
  });

  it('does not merge CDP into an LLDP entry with other addresses or an ambiguous match', () => {
    const otherLLDP = {
      ...mikrotikLLDP, chassisID: 'd0:ea:11:00:00:01', managementAddresses: ['192.168.88.1'],
    };

    expect(mergeNeighbors([otherLLDP, mikrotikCDP])).toHaveLength(2);

    const noAddrLLDP = { ...mikrotikLLDP, managementAddresses: [] };
    const noAddrOther = { ...noAddrLLDP, chassisID: 'd0:ea:11:00:00:01' };

    expect(mergeNeighbors([noAddrLLDP, noAddrOther, mikrotikCDP])).toHaveLength(3);
  });

  it('builds one row per neighbor and one row for a NIC without neighbors', () => {
    const rows = neighborRows(physicalNics(linkMonitors, 'n1'));

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      nic: 'eno1', device: 'MikroTik', port: 'ether1', protocols: 'CDP, LLDP', address: '10.0.0.6'
    });
    expect(rows[1]).toMatchObject({
      nic: 'eno2', device: '', state: 'down'
    });
  });

  it('flags NICs that see more than one neighbor', () => {
    const nics = [{ name: 'eno1', neighbors: [mikrotikLLDP, mikrotikCDP, spark] }, { name: 'eno2', neighbors: [mikrotikLLDP] }];

    expect(nicsWithManyNeighbors(nics)).toStrictEqual(['eno1']);
  });

  it('formats the port with its description when it differs', () => {
    expect(formatPort(spark)).toBe('4c:bb:47:2d:69:c8 (enP7s7)');
    expect(formatPort(mikrotikLLDP)).toBe('ether1');
    expect(formatPort({})).toBe('');
  });
});
