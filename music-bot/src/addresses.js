// The address of Stellarr that a person puts in the settings, checked before the credential is sent to it.
import { BlockList, isIP } from "node:net";

const ownNetworks = new BlockList();
for (const [network, prefix] of /** @type {const} */ ([["127.0.0.0", 8], ["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["169.254.0.0", 16]]))
  ownNetworks.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of /** @type {const} */ ([["::1", 128], ["fc00::", 7], ["fe80::", 10]]))
  ownNetworks.addSubnet(network, prefix, "ipv6");

/**
 * Whether traffic to a host stays on this machine or its own network: a private address, or a name of one label
 * such as a container's.
 * @param {string} hostname As `URL.hostname` writes it, with an IPv6 address in brackets.
 */
function isLocal(hostname) {
  const host = hostname.replace(/^\[|\]$/g, "");
  const family = isIP(host);
  return family === 0 ? !host.includes(".") : ownNetworks.check(host, family === 6 ? "ipv6" : "ipv4");
}

/**
 * What is wrong with the address of the instance, or null.
 * @param {string} text
 * @param {{ allowPlaintext: boolean }} options
 */
export function instanceFault(text, { allowPlaintext }) {
  const url = URL.canParse(text) ? new URL(text) : null;
  if (!url || url.href !== `${url.origin}/`) return "expected the address alone, without a path, for example https://chat.example.com.";
  if (url.protocol === "https:" || (url.protocol === "http:" && allowPlaintext && isLocal(url.hostname))) return null;
  return "the address has to start with https://.";
}
