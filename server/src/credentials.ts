/**
 * Backwards-compatible facade for encrypted credential Vault primitives.
 * Canonical modules live under `server/src/providers/vault*.ts`.
 */
export {
  createCredential,
  createCredentialAdminService,
  createCredentialStore,
  revokeCredential,
  rotateCredential,
} from "./providers/vault";
export {
  type CredentialAdminService,
  type CredentialExecutor,
  type CredentialInput,
  type CredentialKind,
  CredentialRefusedError,
  type CredentialSecretReader,
  type CredentialStatus,
  type CredentialStatusReader,
  type CredentialStore,
  type CredentialStoreValue,
  CredentialUnusableError,
  decryptCredentialForUse,
  decryptSecret,
  encryptSecret,
  type ModelCredentialSecretReader,
  type ModelKeyName,
  resolveModelApiKey,
  resolveVaultProviderApiKey,
} from "./providers/vault-crypto";
