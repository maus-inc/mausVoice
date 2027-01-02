/** The transcript update was dispatched but its result cannot be established. */
export class UnconfirmedTranscriptSaveError extends Error {
  constructor(cause: unknown) {
    super("The transcript update could not be confirmed.", { cause });
    this.name = "UnconfirmedTranscriptSaveError";
  }
}
