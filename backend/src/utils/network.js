'use strict';

/**
 * Which addresses of this machine a phone can actually reach.
 *
 * The attendance QR encodes a URL. If that URL names an address this machine
 * does not hold, the phone gets ERR_CONNECTION_REFUSED and the employee sees
 * nothing — no error we can explain, just a dead browser page. That is the
 * single most likely way this feature breaks in practice, because the laptop's
 * DHCP lease changes and `FRONTEND_URL` keeps pointing at yesterday's address.
 *
 * So rather than trusting a hand-written address, we look at the interfaces
 * this machine holds right now and rank them by how likely a phone on the
 * office Wi-Fi is to reach them.
 */

const os = require('os');

/** Interface names that belong to a virtual adapter, not a real network. */
const VIRTUAL_NAME = /vethernet|virtualbox|vmware|hyper-?v|docker|loopback|bridge|tap[-\s]|tun\d|zerotier|tailscale|radmin|npcap|bluetooth|wsl/i;

/** Names that mean "the wire or the Wi-Fi an employee's phone is also on". */
const WIFI_NAME = /wi-?fi|wireless|wlan|airport|en0/i;
const WIRED_NAME = /ethernet|^en\d|^eth\d|local area connection/i;

/** Subnets handed out by virtualisation software rather than a router. */
function virtualSubnet(ip) {
  if (ip.startsWith('192.168.56.')) return true; // VirtualBox host-only
  if (ip.startsWith('192.168.137.')) return true; // Windows "Mobile hotspot"
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true; // Docker / bridge
  return false;
}

/**
 * Score one candidate. Higher is more likely to be the address a phone on the
 * same Wi-Fi can open.
 */
function score(name, ip) {
  let value = 50;

  if (VIRTUAL_NAME.test(name)) value = 5;
  else if (WIFI_NAME.test(name)) value = 100;
  else if (WIRED_NAME.test(name)) value = 85;

  // A host-only or hotspot adapter almost always takes the first host address
  // of its own subnet, because it *is* the gateway. A machine that merely sits
  // on the office network gets whatever the router hands out. This machine, for
  // instance, holds 192.168.63.1 and 192.168.54.1 on virtual adapters named
  // plainly "Ethernet 4" and "Ethernet 5" — the last octet is the only signal
  // that separates them from the real Wi-Fi address.
  if (ip.endsWith('.1')) value -= 30;
  if (virtualSubnet(ip)) value -= 40;

  // Private ranges are the point of the exercise; a public address on a laptop
  // is usually a VPN exit and not reachable from the office floor.
  const isPrivate =
    ip.startsWith('192.168.') ||
    ip.startsWith('10.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
  if (!isPrivate) value -= 25;

  return value;
}

/**
 * Every IPv4 address this machine currently holds that something else on the
 * network could dial, best candidate first.
 *
 * Loopback is excluded deliberately: it is reachable from this machine and
 * nowhere else, so offering it as a QR host would be offering a dead end.
 */
function lanAddresses() {
  const out = [];
  const interfaces = os.networkInterfaces();

  for (const [name, addrs] of Object.entries(interfaces)) {
    for (const addr of addrs || []) {
      const family = addr.family === 'IPv4' || addr.family === 4;
      if (!family || addr.internal) continue;
      // 169.254.x.x means DHCP failed. Nothing can route to it.
      if (addr.address.startsWith('169.254.')) continue;
      out.push({
        address: addr.address,
        interface: name,
        virtual: VIRTUAL_NAME.test(name) || virtualSubnet(addr.address),
        score: score(name, addr.address),
      });
    }
  }

  return out.sort((a, b) => b.score - a.score || a.address.localeCompare(b.address));
}

/** The single best guess at an address a phone on this network can open. */
function bestLanAddress() {
  return lanAddresses()[0]?.address || null;
}

/** Does this machine hold `ip` right now? */
function holdsAddress(ip) {
  if (!ip) return false;
  if (ip === '127.0.0.1' || ip === '::1' || ip === '0.0.0.0') return true;
  return lanAddresses().some((c) => c.address === ip);
}

/** An IPv4 literal, as opposed to a hostname we cannot verify locally. */
function isIpv4(host) {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(String(host || ''));
}

module.exports = { lanAddresses, bestLanAddress, holdsAddress, isIpv4 };
