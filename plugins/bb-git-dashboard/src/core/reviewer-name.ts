import { z } from "zod";

/** A reviewer as a forge's user name; Azure DevOps takes an identifier, which fits the same rule. */
export const reviewerName = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_-]{0,99}$/);
