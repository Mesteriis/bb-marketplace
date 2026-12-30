// A command that did not leave the panel: the passphrase was cancelled, the signing session did not open, or the state
// moved on before the send. It is not an answer (D914): nothing is claimed about an outcome, and the command id stays.
export class NotSent extends Error {
  constructor(readonly reason: string) {
    super("not_sent");
    this.name = "NotSent";
  }
}
