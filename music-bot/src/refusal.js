/** A reason to say no that a member may read. Every other error is a fault, which only the log tells in full. */
export class Refusal extends Error {
  /** @param {string} message A whole sentence. @param {{ cause?: unknown }} [options] `cause`: what the log says besides. */
  constructor(message, options) {
    super(message, options);
    this.name = "Refusal";
  }
}
