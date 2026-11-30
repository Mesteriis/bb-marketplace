import { z } from "zod";

export const NETWORK_KIND_PATTERN = "[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?";
export const NetworkProtocol = z.string().regex(new RegExp(`^${NETWORK_KIND_PATTERN}$`));
export type NetworkProtocol = z.infer<typeof NetworkProtocol>;

export const BuiltinNetworkProtocol = z.enum(["s3", "webdav", "smb", "ftp"]);
export const ExtensionProtocol = NetworkProtocol.refine((kind) =>
  !BuiltinNetworkProtocol.safeParse(kind).success && !["local", "host", "sftp", "archive"].includes(kind),
);
