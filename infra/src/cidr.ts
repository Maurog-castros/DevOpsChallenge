/**
 * Cálculo de subredes IPv4 (equivalente a la función `cidrsubnet` de Terraform).
 *
 * Se implementa como función pura en lugar de escribir los rangos a mano en cada stack:
 * así basta con cambiar `vpcCidr` y todas las subredes se recalculan sin solaparse.
 */

function ipToInt(ip: string): number {
  const octets = ip.split('.').map(Number);
  if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
    throw new Error(`Dirección IPv4 inválida: ${ip}`);
  }
  return octets.reduce((acc, octet) => acc * 256 + octet, 0);
}

function intToIp(value: number): string {
  return [24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256).join('.');
}

export interface ParsedCidr {
  base: number;
  prefix: number;
}

export function parseCidr(cidr: string): ParsedCidr {
  const [ip, prefixText] = cidr.split('/');
  const prefix = Number(prefixText);
  if (ip === undefined || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
    throw new Error(`CIDR inválido: ${cidr}`);
  }
  const base = ipToInt(ip);
  if (base % 2 ** (32 - prefix) !== 0) {
    throw new Error(`CIDR inválido: ${cidr} tiene bits de host distintos de cero`);
  }
  return { base, prefix };
}

/**
 * Devuelve la subred número `index` que resulta de dividir `cidr` agregando `newBits`
 * bits al prefijo. Ejemplo: cidrSubnet('10.0.0.0/16', 4, 2) → '10.0.32.0/20'.
 */
export function cidrSubnet(cidr: string, newBits: number, index: number): string {
  const { base, prefix } = parseCidr(cidr);
  const newPrefix = prefix + newBits;
  // AWS no admite subredes más pequeñas que /28.
  if (newBits < 1 || newPrefix > 28) {
    throw new Error(`No se puede dividir ${cidr} en subredes /${newPrefix} (mínimo /28 en AWS)`);
  }
  const count = 2 ** newBits;
  if (!Number.isInteger(index) || index < 0 || index >= count) {
    throw new Error(
      `Índice ${index} fuera de rango: ${cidr} admite ${count} subredes /${newPrefix}`,
    );
  }
  return `${intToIp(base + index * 2 ** (32 - newPrefix))}/${newPrefix}`;
}

/** Indica si dos bloques CIDR comparten alguna dirección. */
export function cidrsOverlap(a: string, b: string): boolean {
  const x = parseCidr(a);
  const y = parseCidr(b);
  const xEnd = x.base + 2 ** (32 - x.prefix);
  const yEnd = y.base + 2 ** (32 - y.prefix);
  return x.base < yEnd && y.base < xEnd;
}
