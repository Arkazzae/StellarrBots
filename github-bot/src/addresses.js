// The two addresses of Stellarr that a person puts in the settings, checked before anything is sent to them.
// None of the faults repeats the address, since a webhook's address is a credential.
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

/** @param {URL} url @param {boolean} allowPlaintext */
const isSafe = (url, allowPlaintext) => url.protocol === "https:" || (url.protocol === "http:" && allowPlaintext && isLocal(url.hostname));

/**
 * What is wrong with the address of the instance, or null.
 * @param {string} text
 * @param {{ allowPlaintext: boolean }} options
 */
export function instanceFault(text, { allowPlaintext }) {
  const url = URL.canParse(text) ? new URL(text) : null;
  if (!url || url.href !== `${url.origin}/`) return "expected the address alone, without a path, for example https://chat.example.com.";
  return isSafe(url, allowPlaintext) ? null : "the address has to start with https://.";
}

/**
 * Takes the address Stellarr shows once apart, so that the secret can travel in a header and stay out of proxy logs.
 * @param {string} text
 * @param {{ allowPlaintext: boolean }} options
 * @returns {{ endpoint: string, secret: string } | { fault: string }}
 */
export function webhookAddress(text, { allowPlaintext }) {
  if (!URL.canParse(text)) return { fault: "this is not an address. Copy the whole address of the webhook from Stellarr." };
  const url = new URL(text);
  const path = /^\/api\/webhooks\/([\w-]+)\/([\w-]+)$/.exec(url.pathname);
  if (!path || url.search || url.hash || url.username || url.password)
    return { fault: "expected an address like https://chat.example.com/api/webhooks/<id>/<secret>." };
  if (!isSafe(url, allowPlaintext)) return { fault: "the address has to start with https://." };
  return { endpoint: `${url.origin}/api/webhooks/${path[1]}`, secret: path[2] };
}
