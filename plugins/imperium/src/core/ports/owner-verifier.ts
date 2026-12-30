/** Только на время исполнения команды. В события и хранилище не передаётся. */
export type OwnerConfirmation = { readonly __ownerConfirmation: unique symbol };

export interface OwnerBinding {
  readonly taskId: string;
  readonly attemptId: string;
  readonly action: "accept_result" | "reassign";
}

export interface OwnerVerifier {
  consume(token: unknown, binding: OwnerBinding): boolean;
}
