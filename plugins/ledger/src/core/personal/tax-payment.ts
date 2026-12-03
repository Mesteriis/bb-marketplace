// A Spanish tax paid from an owner account: BBVA writes it as «Pago de impuestos · Nrc. <code> · NRC. <code>».
// Which form (130, 303, 100…) it paid is not in the statement: only the declaration says it.

const pattern = /\bpago\s+de\s+impuestos\b/iu;

export const isAeatTaxPayment = (description: string) => pattern.test(description);
