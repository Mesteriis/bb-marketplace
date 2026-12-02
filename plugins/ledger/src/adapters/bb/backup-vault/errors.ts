type BackupVaultErrorCode =
  | "authentication"
  | "configuration"
  | "conflict"
  | "format"
  | "git"
  | "invalid-id"
  | "invalid-key"
  | "not-found"
  | "size";

export class BackupVaultError extends Error {
  readonly code: BackupVaultErrorCode;

  constructor(code: BackupVaultErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = "BackupVaultError";
  }
}
