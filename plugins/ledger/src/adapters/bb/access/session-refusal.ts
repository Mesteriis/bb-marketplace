/**
 * The owner-session refusal given before a handler runs: the token is not valid and the request did nothing, so
 * the client may enter again and repeat it. Any other refusal may follow a change already made.
 */
export const sessionRefusedMessage = "Сеанс Ledger недействителен: запрос не выполнялся.";
