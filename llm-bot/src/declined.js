/** A question that gets no answer, with the words for the member who asked. Only they see them. */
export class Declined extends Error {
  /** @param {string} message At most 200 characters, which is what Stellarr shows. */
  constructor(message) {
    super(message);
    this.name = "Declined";
  }
}
