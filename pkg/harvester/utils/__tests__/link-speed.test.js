import { formatLinkSpeed, formatLinkSpeedRange } from '../link-speed';

describe('formatLinkSpeed', () => {
  it('should return an empty string for an unknown speed', () => {
    expect(formatLinkSpeed(undefined)).toBe('');
    expect(formatLinkSpeed(0)).toBe('');
    expect(formatLinkSpeed(-1)).toBe('');
    expect(formatLinkSpeed('abc')).toBe('');
  });

  it('should use Mb/s below 1 Gb/s', () => {
    expect(formatLinkSpeed(10)).toBe('10 Mb/s');
    expect(formatLinkSpeed(100)).toBe('100 Mb/s');
  });

  it('should use Gb/s from 1 Gb/s', () => {
    expect(formatLinkSpeed(1000)).toBe('1 Gb/s');
    expect(formatLinkSpeed(2500)).toBe('2.5 Gb/s');
    expect(formatLinkSpeed(10000)).toBe('10 Gb/s');
    expect(formatLinkSpeed(25000)).toBe('25 Gb/s');
    expect(formatLinkSpeed('100000')).toBe('100 Gb/s');
  });
});

describe('formatLinkSpeedRange', () => {
  it('should return an empty string when no node reports a speed', () => {
    expect(formatLinkSpeedRange()).toBe('');
    expect(formatLinkSpeedRange([undefined, 0])).toBe('');
  });

  it('should return a single speed when all nodes agree', () => {
    expect(formatLinkSpeedRange([25000, 25000, 25000])).toBe('25 Gb/s');
  });

  it('should ignore nodes without a speed', () => {
    expect(formatLinkSpeedRange([10000, undefined, 0, 10000])).toBe('10 Gb/s');
  });

  it('should return a range when speeds differ', () => {
    expect(formatLinkSpeedRange([25000, 10000, 25000])).toBe('10-25 Gb/s');
    expect(formatLinkSpeedRange([100, 1000])).toBe('100 Mb/s - 1 Gb/s');
  });
});
