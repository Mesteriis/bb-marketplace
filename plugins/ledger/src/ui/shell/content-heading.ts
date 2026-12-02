import { createContext } from "react";

/** The shell supplies the top-level heading for embedded content. */
export const LedgerContentHeading = createContext<"h1" | "h2">("h1");
