// Helpers for the LLDP/CDP neighbor information that the network controller
// writes to LinkMonitor status.linkStatus[node][].neighbors.

const DEVICE = 'device';

/**
 * Collects the physical NICs of a node from every LinkMonitor, one entry per NIC.
 */
export function physicalNics(linkMonitors = [], nodeName) {
  const byName = {};

  linkMonitors.forEach((lm) => {
    (lm?.status?.linkStatus?.[nodeName] || []).forEach((link) => {
      if (link.type !== DEVICE) {
        return;
      }
      const cur = byName[link.name];

      if (!cur || (link.neighbors?.length || 0) > (cur.neighbors?.length || 0)) {
        byName[link.name] = link;
      }
    });
  });

  return Object.values(byName).sort((a, b) => a.name.localeCompare(b.name));
}

function shareAddress(a, b) {
  const x = a.managementAddresses || [];
  const y = b.managementAddresses || [];

  return !x.length || !y.length || x.some((ip) => y.includes(ip));
}

/**
 * Merges the LLDP and CDP entries that a switch sends for the same port.
 *
 * Entries of the same protocol are never merged: the agent already reports one
 * entry per protocol, chassis ID, and port ID, so two LLDP entries are two
 * devices even when they share a system name and port ID (for example two
 * factory-named switches). An LLDP entry and a CDP entry are merged only when
 * they have the same device name and port ID, do not list different management
 * addresses, and the match is unambiguous.
 */
export function mergeNeighbors(neighbors = []) {
  const merged = [];

  neighbors.forEach((n) => {
    const protocol = n.protocol.toUpperCase();
    const device = n.systemName || n.chassisID;
    const candidates = merged.filter((m) => m.device === device &&
      m.portID === n.portID &&
      !m.protocols.includes(protocol) &&
      shareAddress(m, n));
    const found = candidates.length === 1 ? candidates[0] : undefined;

    if (found) {
      found.protocols = [...found.protocols, protocol].sort();
      found.managementAddresses = [...new Set([...found.managementAddresses, ...(n.managementAddresses || [])])];
      ['portDescription', 'systemDescription', 'vlan', 'mtu', 'mauType', 'chassisID'].forEach((k) => {
        if (!found[k] && n[k]) {
          found[k] = n[k];
        }
      });

      return;
    }
    merged.push({
      ...n,
      device,
      protocols:           [protocol],
      managementAddresses: [...(n.managementAddresses || [])],
    });
  });

  return merged;
}

/**
 * Formats a port as "<id>" or "<id> (<description>)" when the description adds information.
 */
export function formatPort(n) {
  if (!n?.portID) {
    return '';
  }
  if (n.portDescription && n.portDescription !== n.portID) {
    return `${ n.portID } (${ n.portDescription })`;
  }

  return n.portID;
}

/**
 * One table row per NIC and neighbor. NICs without a neighbor get one row.
 */
export function neighborRows(nics = []) {
  const rows = [];

  nics.forEach((nic) => {
    const neighbors = mergeNeighbors(nic.neighbors);
    const base = {
      nic:        nic.name,
      state:      nic.state,
      mac:        nic.mac,
      speed:      nic.speed,
      count:      neighbors.length,
    };

    if (!neighbors.length) {
      rows.push({
        ...base, id: `${ nic.name }/-`, device: '', port: '', vlan: '', address: '', protocols: '', phy: '',
      });

      return;
    }
    neighbors.forEach((n) => {
      rows.push({
        ...base,
        id:          `${ nic.name }/${ n.protocol }/${ n.chassisID }/${ n.portID }`,
        device:      n.device,
        description: n.systemDescription,
        port:        formatPort(n),
        vlan:        n.vlan || '',
        address:     n.managementAddresses.join(', '),
        protocols:   n.protocols.join(', '),
        phy:         n.mauType || '',
      });
    });
  });

  return rows;
}

/**
 * NICs that report more than one neighbor. A standard bridge never forwards
 * LLDP frames, so this usually means an unmanaged switch is in the path.
 */
export function nicsWithManyNeighbors(nics = []) {
  return nics.filter((nic) => mergeNeighbors(nic.neighbors).length > 1).map((nic) => nic.name);
}
