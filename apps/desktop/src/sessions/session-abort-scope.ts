/**
 * Abort scope for a transcription session's own requests.
 *
 * The pretranscriber manages the spans it dispatches, but the final
 * whole-recording request is issued by the session itself, and that request can
 * still be running when the user discards the dictation. Without a signal, the
 * sidecar keeps inferring audio nobody will read and the next recording queues
 * behind it, so the session aborts this scope in `cleanup`.
 */
export class SessionAbortScope {
  private readonly controller = new AbortController();

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  get isAborted(): boolean {
    return this.controller.signal.aborted;
  }

  /** Aborts the scope. Safe to call more than once. */
  abort(): void {
    this.controller.abort();
  }

  /**
   * Aborts this scope and hands back a successor that is already aborted.
   *
   * Callers hold the scope they started with and compare identity against the
   * session's current one, so a scope that is only aborted still reads as
   * current and lets an outcome for a dead take touch the session. Retiring it
   * keeps that identity check meaningful without leaving a live scope behind
   * for a take that does not exist.
   */
  retire(): SessionAbortScope {
    this.abort();
    const successor = new SessionAbortScope();
    successor.abort();
    return successor;
  }
}
