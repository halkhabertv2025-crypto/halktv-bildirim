import ipaddr from 'ipaddr.js';

function address(value: string): ipaddr.IPv4 | ipaddr.IPv6 {
  const parsed = ipaddr.parse(value.trim());
  return parsed instanceof ipaddr.IPv6 && parsed.isIPv4MappedAddress()
    ? parsed.toIPv4Address()
    : parsed;
}

export function matchesCidr(ip: string, cidr: string): boolean {
  try {
    const parsedIp = address(ip);
    const [network, prefix] = ipaddr.parseCIDR(cidr);
    const normalizedNetwork =
      network instanceof ipaddr.IPv6 && network.isIPv4MappedAddress()
        ? network.toIPv4Address()
        : network;
    return (
      parsedIp.kind() === normalizedNetwork.kind() && parsedIp.match(normalizedNetwork, prefix)
    );
  } catch {
    return false;
  }
}

export function isTrustedProxy(ip: string, trustedCidrs: readonly string[]): boolean {
  return trustedCidrs.some((cidr) => matchesCidr(ip, cidr));
}

export function validateCidrs(cidrs: readonly string[]): boolean {
  return cidrs.every((cidr) => {
    try {
      ipaddr.parseCIDR(cidr);
      return true;
    } catch {
      return false;
    }
  });
}
