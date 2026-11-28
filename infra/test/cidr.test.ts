import { describe, expect, it } from 'vitest';

import { cidrSubnet, cidrsOverlap, parseCidr } from '../src/cidr.js';

describe('cidrSubnet', () => {
  it.each([
    ['10.0.0.0/16', 4, 0, '10.0.0.0/20'],
    ['10.0.0.0/16', 4, 1, '10.0.16.0/20'],
    ['10.0.0.0/16', 4, 2, '10.0.32.0/20'],
    ['10.0.0.0/16', 4, 15, '10.0.240.0/20'],
    ['10.20.0.0/16', 8, 3, '10.20.3.0/24'],
    ['192.168.10.0/24', 4, 1, '192.168.10.16/28'],
    ['172.16.0.0/12', 4, 1, '172.17.0.0/16'],
  ])('%s + %i bits, índice %i → %s', (cidr, newBits, index, expected) => {
    expect(cidrSubnet(cidr, newBits, index)).toBe(expected);
  });

  it('rechaza índices fuera de rango', () => {
    expect(() => cidrSubnet('10.0.0.0/16', 4, 16)).toThrow(/fuera de rango/);
    expect(() => cidrSubnet('10.0.0.0/16', 4, -1)).toThrow(/fuera de rango/);
  });

  it('rechaza subredes más pequeñas que /28', () => {
    expect(() => cidrSubnet('10.0.0.0/24', 8, 0)).toThrow(/mínimo \/28/);
  });

  it('rechaza newBits menor que 1', () => {
    expect(() => cidrSubnet('10.0.0.0/16', 0, 0)).toThrow(/mínimo \/28/);
  });
});

describe('parseCidr', () => {
  it.each(['10.0.0.0', '10.0.0.0/33', '10.0.0.256/16', '10.0.0/16', 'a.b.c.d/16'])(
    'rechaza %j',
    (cidr) => {
      expect(() => parseCidr(cidr)).toThrow(/inválid/);
    },
  );

  it('rechaza CIDRs con bits de host', () => {
    expect(() => parseCidr('10.0.1.0/16')).toThrow(/bits de host/);
  });
});

describe('cidrsOverlap', () => {
  it('detecta solapamiento y contención', () => {
    expect(cidrsOverlap('10.0.0.0/16', '10.0.32.0/20')).toBe(true);
    expect(cidrsOverlap('10.0.0.0/20', '10.0.0.0/20')).toBe(true);
  });

  it('subredes contiguas no se solapan', () => {
    expect(cidrsOverlap('10.0.0.0/20', '10.0.16.0/20')).toBe(false);
    expect(cidrsOverlap('10.10.0.0/16', '10.20.0.0/16')).toBe(false);
  });
});
