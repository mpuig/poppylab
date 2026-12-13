// Check the captured generation again after awaiting, including inside queued work.
export class AppGeneration {
  private session = 0;
  private conversation = 0;

  resetSession(): void {
    this.session += 1;
    this.switchConversation();
  }

  switchConversation(): void {
    this.conversation += 1;
  }

  captureSession(): () => boolean {
    const session = this.session;
    return () => this.session === session;
  }

  captureConversation(): () => boolean {
    const conversation = this.conversation;
    return () => this.conversation === conversation;
  }
}
