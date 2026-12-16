import { attachTrace, traceDestination } from "./protocol-event";

/** Speculative discovery stays private until routing adopts that connection. */
export class PreparedTrace extends Array<string> {
  attach(target: string[]) {
    attachTrace(this, target);
  }

  override push(...lines: string[]): number {
    const target = traceDestination(this);
    return target === this ? super.push(...lines) : target.push(...lines);
  }
}
