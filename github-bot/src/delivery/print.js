// Delivery of a trial run: the message goes to the terminal, and nowhere else.
import { messageLimit } from "../text.js";

/** @param {(text: string) => void} write @returns {import("../outbox.js").Delivery} */
export const printDelivery = write => ({
  async post({ text }) {
    write(`\n----- message, ${text.length} of ${messageLimit} characters -----\n${text}\n${"-".repeat(40)}\n`);
    return { result: "delivered" };
  }
});
