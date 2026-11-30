import { z } from "zod";

const FieldName = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/).refine((name) =>
  !["constructor", "prototype", "host", "port", "username", "tls", "tlsPin", "plaintextConsent"].includes(name),
);
export const ProfileSchema = z.record(FieldName, z.strictObject({
  type: z.enum(["string", "number", "boolean", "secret"]),
  title: z.string().min(1).max(120).optional(),
  required: z.boolean().optional(),
})).refine((fields) => Object.keys(fields).length <= 32);
export type ProfileSchema = z.infer<typeof ProfileSchema>;

const scalars = {
  string: z.string().max(4096),
  number: z.number(),
  boolean: z.boolean(),
  secret: z.string().min(1).max(4096),
};

export function profileFields(schema: ProfileSchema, secrets: boolean) {
  const shape: Record<string, z.ZodType> = {};
  for (const [name, field] of Object.entries(schema)) {
    if ((field.type === "secret") === secrets) {
      const value = scalars[field.type];
      shape[name] = field.required === false ? value.optional() : value;
    }
  }
  return z.strictObject(shape);
}

export const PublicProfileFields = z.record(FieldName, z.union([scalars.string, scalars.number, scalars.boolean]))
  .refine((fields) => Object.keys(fields).length <= 32);
export const SecretProfileFields = z.record(FieldName, scalars.secret)
  .refine((fields) => Object.keys(fields).length <= 32);


export const ProviderAddress = z.enum(["network", "none"]);
export type ProviderAddress = z.infer<typeof ProviderAddress>;

export function hasSecretFields(schema: ProfileSchema): boolean {
  return Object.values(schema).some(({ type }) => type === "secret");
}
