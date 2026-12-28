import { expandIPv6, v4FromHextets } from './url-validation';

/**
 * The part of a client address that identifies its network, for rate limits. A
 * home or a server usually gets a whole IPv6 /64 and can send from any address
 * in it, so counting single addresses would limit nothing. An IPv4-mapped
 * address counts as its IPv4 address; anything else is returned unchanged.
 */
export function clientNetwork(address: string): string {
  const groups = address.includes(':') ? expandIPv6(address) : null;
  if (!groups) return address;
  const isMapped = groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff;
  if (isMapped) return v4FromHextets(groups[6] ?? 0, groups[7] ?? 0);
  const prefix = groups.slice(0, 4).map((group) => group.toString(16));
  return `${prefix.join(':')}::/64`;
}
