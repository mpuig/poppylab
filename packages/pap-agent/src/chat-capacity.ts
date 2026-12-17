/** Per-isolate pressure guard, separate from durable public budgets. */
export class ChatCapacity {
  private active = 0;
  private starts = 0;
  private since = Date.now();

  acquire(publicMode: boolean, now = Date.now()) {
    if (now - this.since > 60_000) {
      this.starts = 0;
      this.since = now;
    }
    if (
      this.active >= (publicMode ? 20 : 3) ||
      this.starts >= (publicMode ? 120 : 20)
    )
      return;
    this.active++;
    this.starts++;
    let held = true;
    return () => {
      if (held) this.active--;
      held = false;
    };
  }
}
