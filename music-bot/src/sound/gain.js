/**
 * How much the samples are multiplied for a volume in percent. The ear hears steps, not multiples, so below 100 the
 * square makes 50% sound about half as loud.
 * @param {number} percent
 */
const factor = percent => (percent <= 100 ? (percent / 100) ** 2 : percent / 100);

/** The volume. A change glides over one block of 20 ms, since a jump would be heard as a click. */
export class Gain {
  /** @param {number} percent */
  constructor(percent) { this.level = this.target = factor(percent); }

  /** @param {number} percent */
  set(percent) { this.target = factor(percent); }

  /** Changes the block itself. @param {Float32Array} block Two channels in turns. */
  apply(block) {
    if (this.level === 1 && this.target === 1) return;
    const step = (this.target - this.level) / (block.length / 2);
    for (let at = 0; at < block.length; at += 2) {
      this.level += step;
      block[at] *= this.level;
      block[at + 1] *= this.level;
    }
    this.level = this.target;
  }
}
