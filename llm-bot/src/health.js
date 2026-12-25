// Whether the bot can do its work. An outage elsewhere is no trouble of the bot's: it waits. Trouble is what only a
// person can end: a key the provider refuses, a model that does not exist, a folder that cannot be written.
import { createServer } from "node:http";

export class Health {
  /** @type {Map<string, string>} */
  #troubles = new Map();

  /** @param {string} about @param {string} what */
  trouble(about, what) { this.#troubles.set(about, what); }

  /** @param {string} about */
  fine(about) { this.#troubles.delete(about); }

  get troubles() { return [...this.#troubles.values()]; }

  /**
   * Answers the health check of the container, on the loopback address only.
   * @param {number} port
   * @returns {Promise<{ port: number, close(): Promise<void> }>}
   */
  async listen(port) {
    const server = createServer((_request, response) => {
      const { troubles } = this;
      response.writeHead(troubles.length ? 503 : 200, { "Content-Type": "text/plain; charset=utf-8", Connection: "close" });
      response.end(troubles.length ? troubles.join("\n") + "\n" : "ok\n");
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => resolve(undefined));
    });
    const address = /** @type {import("node:net").AddressInfo} */ (server.address());
    return {
      port: address.port,
      close: () => new Promise(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      })
    };
  }
}
