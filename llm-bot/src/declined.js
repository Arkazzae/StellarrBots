import { shorten } from "./text.js";
import { longestText } from "./texts.js";

/** A question that gets no answer, with the words for the member who asked. Only they see them. */
export class Declined extends Error {
  /** @param {string} message One of the texts, filled in. */
  constructor(message) {
    super(shorten(message, longestText));
    this.name = "Declined";
  }
}
