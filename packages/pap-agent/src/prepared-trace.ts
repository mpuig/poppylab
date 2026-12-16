/** Speculative discovery stays private until routing adopts that connection.
 * Existing transports take arrays; permission refusal can also replace the
 * last request line via at(-1) and pop(). Forward all three operations. */
export class PreparedTrace extends Array<string> {
  private target?: string[];

  attach(target: string[]) {
    if (this.target || target === this) throw Error("Trace already attached");
    target.push(...this);
    this.length = 0;
    this.target = target;
  }

  override push(...lines: string[]) {
    return this.target ? this.target.push(...lines) : super.push(...lines);
  }

  override at(index: number) {
    return this.target ? this.target.at(index) : super.at(index);
  }

  override pop() {
    return this.target ? this.target.pop() : super.pop();
  }
}
