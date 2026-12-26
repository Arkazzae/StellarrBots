// Which addresses a link may lead to. A member's link is fetched from inside the operator's network, where a router or
// a database may answer without asking who is there. So a link may only lead to addresses of the public internet.
import { lookup as systemLookup } from "node:dns";
import { BlockList, isIP } from "node:net";
import { Refusal } from "../refusal.js";

const notPublic = new BlockList();
for (const [network, prefix] of /** @type {const} */ ([
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24],
  ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]
])) notPublic.addSubnet(network, prefix, "ipv4");
// Of IPv6 only 2000::/3 is public. In it are ranges that wrap an IPv4 address (Teredo, 6to4) or lead nowhere.
for (const [network, prefix] of /** @type {const} */ ([["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]))
  notPublic.addSubnet(network, prefix, "ipv6");
const publicSix = new BlockList();
publicSix.addSubnet("2000::", 3, "ipv6");

/** @param {string} address An IP address without brackets. */
export function isPublic(address) {
  const family = isIP(address);
  if (family === 4) return !notPublic.check(address, "ipv4");
  return family === 6 && publicSix.check(address, "ipv6") && !notPublic.check(address, "ipv6");
}

const elsewhere = () => new Refusal("This link leads into a private network, where I do not go.");

/** @typedef {(hostname: string, options: import("node:dns").LookupAllOptions, callback: (error: NodeJS.ErrnoException | null, addresses: import("node:dns").LookupAddress[]) => void) => void} Lookup */

export class Guard {
  #trusted;
  #lookup;

  /**
   * @param {string[]} trustedHosts Hosts that may be anywhere, as `name` or `name:port`.
   * @param {Lookup} [lookup]
   */
  constructor(trustedHosts, lookup = systemLookup) {
    this.#trusted = new Set(trustedHosts.map(host => host.toLowerCase()));
    this.#lookup = lookup;
  }

  /** @param {URL} url */
  trusts(url) { return this.#trusted.has(url.hostname) || this.#trusted.has(url.host); }

  /** Throws for an address the bot does not fetch. Names are looked at in `lookup`, when they are resolved. @param {URL} url */
  check(url) {
    if (this.trusts(url)) {
      if (url.protocol !== "https:" && url.protocol !== "http:") throw new Refusal("I take only links that start with https://.");
      return;
    }
    if (url.protocol !== "https:") throw new Refusal("I take only links that start with https://.");
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && !isPublic(host)) throw elsewhere();
  }

  /**
   * The name lookup for the connection to `url`. The connection goes to the very address that was checked here, so a
   * name that resolves to something else a moment later gains nothing.
   * @param {URL} url
   * @returns {import("node:net").LookupFunction}
   */
  lookup(url) {
    const trusted = this.trusts(url);
    return (hostname, options, callback) => {
      this.#lookup(hostname, { ...options, all: true }, (error, addresses) => {
        if (error) return callback(error, "");
        if (!trusted && !addresses.every(({ address }) => isPublic(address))) return callback(elsewhere(), "");
        if (options.all) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
      });
    };
  }
}
