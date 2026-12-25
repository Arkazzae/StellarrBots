// The addresses a person puts in the settings, checked before anything is sent to them.
import { BlockList, isIP } from "node:net";

const privateRanges = new BlockList();
for (const [network, prefix] of /** @type {const} */ ([["127.0.0.0", 8], ["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["169.254.0.0", 16]]))
  privateRanges.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of /** @type {const} */ ([["::1", 128], ["fc00::", 7], ["fe80::", 10]]))
  privateRanges.addSubnet(network, prefix, "ipv6");

/**
 * Whether traffic to a host stays on this machine or its own network: a private address, or a name of one label
 * such as a container's.
 * @param {string} hostname As `URL.hostname` writes it, with an IPv6 address in brackets.
 */
export function isLocal(hostname) {
  const host = hostname.replace(/^\[|\]$/g, "");
  const family = isIP(host);
  return family === 0 ? !host.includes(".") : privateRanges.check(host, family === 6 ? "ipv6" : "ipv4");
}

/** Endings that never exist on the internet, among them Docker's `host.docker.internal`. */
const homeNames = /\.(?:internal|local|lan|home\.arpa)$/;

/**
 * What is wrong with the address of the Stellarr instance, or null.
 * @param {string} text
 * @param {{ allowPlaintext: boolean }} options
 */
export function instanceFault(text, { allowPlaintext }) {
  const url = URL.canParse(text) ? new URL(text) : null;
  if (!url || url.href !== `${url.origin}/`) return "expected the address alone, without a path, for example https://chat.example.com.";
  const safe = url.protocol === "https:" || (url.protocol === "http:" && allowPlaintext && isLocal(url.hostname));
  return safe ? null : "the address has to start with https://.";
}

/**
 * What is wrong with the address of a model's API, or null. The conversation and the key travel to it, so without
 * encryption it has to be in one's own network.
 * @param {string} text
 */
export function apiFault(text) {
  const url = URL.canParse(text) ? new URL(text) : null;
  if (!url || !/^https?:$/.test(url.protocol) || url.search || url.hash) return "expected an address such as https://llm.example.com/v1";
  if (url.username || url.password) return "an address must not contain a password; use apiKeyVariable";
  if (url.protocol === "https:" || isLocal(url.hostname) || homeNames.test(url.hostname)) return null;
  return "http:// is accepted only for an address in your own network; everything else has to start with https://";
}
