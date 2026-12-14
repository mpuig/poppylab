/** The outbound boundary refused a first approval whose terms ran out. */
export class ApprovalDeadlineExceeded extends Error {
  constructor() {
    super("Approval terms expired before dispatch");
    this.name = "ApprovalDeadlineExceeded";
  }
}
