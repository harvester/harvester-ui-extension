/**
 * Link speeds come from the LinkMonitor status (`linkStatus[node][].speed`),
 * in Mb/s, as reported by the kernel. A missing or zero speed means the
 * speed is unknown, for example when the link has no carrier.
 */

/**
 * Format a link speed in Mb/s the way NIC vendors label ports,
 * e.g. "100 Mb/s", "2.5 Gb/s", "25 Gb/s". Returns '' for an unknown speed.
 * @param {number} mbps
 * @returns {string}
 */
export function formatLinkSpeed(mbps) {
  const speed = Number(mbps);

  if (!Number.isFinite(speed) || speed <= 0) {
    return '';
  }

  if (speed < 1000) {
    return `${ speed } Mb/s`;
  }

  return `${ parseFloat((speed / 1000).toFixed(3)) } Gb/s`;
}

/**
 * Summarize the speeds of the same NIC across several nodes.
 * Returns "25 Gb/s" when every node that reports a speed agrees, a range such
 * as "10-25 Gb/s" when they differ, and '' when no node reports a speed.
 * @param {number[]} speeds
 * @returns {string}
 */
export function formatLinkSpeedRange(speeds = []) {
  const known = speeds.map(Number).filter((s) => Number.isFinite(s) && s > 0);

  if (known.length === 0) {
    return '';
  }

  const min = Math.min(...known);
  const max = Math.max(...known);

  if (min === max) {
    return formatLinkSpeed(min);
  }

  const minLabel = formatLinkSpeed(min);
  const maxLabel = formatLinkSpeed(max);
  const [minValue, minUnit] = minLabel.split(' ');
  const [maxValue, maxUnit] = maxLabel.split(' ');

  return minUnit === maxUnit ? `${ minValue }-${ maxValue } ${ maxUnit }` : `${ minLabel } - ${ maxLabel }`;
}
