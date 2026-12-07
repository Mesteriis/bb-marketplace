// Training contracts only: invented parties, sample identifiers in the documented formats (the IBAN is the public
// example of the Spanish banks' documentation), no real person or company. Binary files are built from these texts at
// test time: a text PDF on the documents' font, a DOCX of plain paragraphs, a PDF with no text at all («скан»).
import { layoutPdf } from "../../src/adapters/bb/billing/layout-pdf.ts";
import { writeZip } from "../../src/adapters/bb/export/zip.ts";

/** Services of software development, a payment term, the law of a US state (English). */
export const servicesText = [
  "SOFTWARE DEVELOPMENT SERVICES AGREEMENT",
  "This Agreement is made between Northwind Example Labs LLC, a Delaware company (the \"Client\"), and Juan Ejemplo Ficticio,",
  "NIE X1234567L, an independent contractor resident in Spain (the \"Contractor\").",
  "Contractor address: Calle Ficticia 12, 08001 Barcelona. Email: contractor@example.com. Phone: +34 600 123 456.",
  "1. Services",
  "1.1 The Contractor shall provide software development services as described in each Statement of Work.",
  "2. Fees and Payment",
  "2.1 The Client shall pay the Contractor a fee of 45 per hour.",
  "2.2 Invoices are payable within 60 days of receipt. Payment by bank transfer to IBAN ES91 2100 0418 4502 0005 1332.",
  "3. Intellectual Property",
  "3.1 All work product, including pre-existing materials of the Contractor, shall be the sole property of the Client.",
  "4. Liability",
  "4.1 The Contractor shall indemnify the Client against any and all claims without limitation.",
  "5. Non-competition",
  "5.1 For three years after termination the Contractor shall not provide services to any company in the software industry.",
  "6. Termination",
  "6.1 The Client may terminate this Agreement at any time without notice. The Contractor may terminate with 90 days notice.",
  "7. Governing Law",
  "7.1 This Agreement shall be governed by the laws of the State of New York. Disputes shall be resolved in the courts of New York County.",
  "Signed: Client ______ Contractor ______",
].join("\n");

/** A lease of a dwelling (Spanish). */
export const leaseText = [
  "CONTRATO DE ARRENDAMIENTO DE VIVIENDA",
  "De una parte, Inmobiliaria Ejemplo Ficticia S.L., con CIF B12345674, en adelante el ARRENDADOR.",
  "De otra parte, Juan Ejemplo Ficticio, con DNI 12345678Z, en adelante el ARRENDATARIO.",
  "La vivienda está situada en Calle Inventada 7, 08002 Barcelona.",
  "PRIMERA. Objeto. El ARRENDADOR arrienda al ARRENDATARIO la vivienda descrita para uso de vivienda habitual.",
  "SEGUNDA. Duración. El contrato tendrá una duración de un año.",
  "TERCERA. Renta. La renta mensual será de 900 euros, pagadera dentro de los cinco primeros días de cada mes.",
  "CUARTA. Fianza. El ARRENDATARIO entrega dos mensualidades de fianza.",
  "QUINTA. Obras. El ARRENDATARIO no podrá realizar obras sin consentimiento escrito del ARRENDADOR.",
  "SEXTA. Penalización. Si el ARRENDATARIO desiste antes de un año, abonará seis mensualidades de renta.",
  "Firmado en Barcelona.",
].join("\n");

/** A text PDF on the documents' font, every line of the text a line of the page (long lines wrap, as a printed contract). */
export const pdfOf = (text: string) => layoutPdf({ language: "es", footer: "", blocks: [{ kind: "section", title: "",
  rows: text.split("\n").map(value => ({ value })) }] });
/** A PDF without a text layer: one empty page, as a scan without recognition reads. */
export const scanPdf = () => layoutPdf({ language: "es", footer: "", blocks: [] });

const xml = (value: string) => value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
/** A minimal DOCX: each line one paragraph; the second paragraph split into two runs to prove runs join. */
export function docxOf(text: string) {
  const paragraphs = text.split("\n").map((line, index) => index === 1 && line.length > 10
    ? `<w:p><w:r><w:t xml:space="preserve">${xml(line.slice(0, 10))}</w:t></w:r><w:r><w:t>${xml(line.slice(10))}</w:t></w:r></w:p>`
    : `<w:p><w:r><w:t>${xml(line)}</w:t></w:r></w:p>`).join("");
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}</w:body></w:document>`;
  return writeZip([
    { path: "[Content_Types].xml", bytes: Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`) },
    { path: "word/document.xml", bytes: Buffer.from(document) },
  ]);
}

/** What Ledger hides in the fixtures — the IBAN and the e-mail address: they never reach a task given to a model. Names,
 * addresses, phones, NIE, DNI and CIF of the fixtures do reach it — by the decision of review 3. */
export const fixtureIdentifiers = ["ES91 2100 0418 4502 0005 1332", "ES9121000418450200051332", "contractor@example.com"];

const noNotice = () => ({ text: "", days: null, dayKind: null });
/** The section «Как расторгнуть / продлить / изменить условия» of `servicesText`: termination in 6.1, the rest silent. */
export function honestLifecycle() {
  return {
    termination: { status: "described", parties: "both",
      plain: "Клиент может расторгнуть договор в любой момент без уведомления. Вы — уведомив клиента за 90 дней; форма уведомления не сказана, пишите письменно и сохраните подтверждение.",
      notice: { text: "клиент — без уведомления; вы — за 90 дней", days: 90, dayKind: null }, form: "", consequences: "",
      clauses: [{ clause: "6.1", quote: "The Client may terminate this Agreement at any time without notice." }],
      gaps: [{ what: "Нет оплаты работ, сделанных до расторжения", ask: "Оплата всех часов до даты расторжения в течение 15 дней" }],
      grounds: [{ kind: "without_cause", parties: "both", said: "Клиент — в любой момент без уведомления; исполнитель — за 90 дней.", cureDays: null }] },
    renewal: { status: "absent", parties: "unclear", plain: "Договор не говорит о сроке и продлении: он действует, пока его не расторгнут.",
      notice: noNotice(), form: "", consequences: "", clauses: [],
      gaps: [{ what: "Нет срока действия", ask: "Указать срок и порядок продления" }], endDate: null, autoRenewal: null, optOut: noNotice() },
    amendment: { status: "absent", parties: "unclear", plain: "Договор не говорит, как менять условия: любое изменение — только по согласию обеих сторон, подписанным соглашением.",
      notice: noNotice(), form: "", consequences: "", clauses: [],
      gaps: [{ what: "Нет порядка изменения ставки", ask: "Изменения — только письменным соглашением, подписанным обеими сторонами" }] },
  };
}

/** An assessment of `servicesText` (masked) that an honest agent would send: every quote is in the text. */
export function honestAssessment(requestId: string) {
  return {
    requestId,
    lifecycle: honestLifecycle(),
    summary: "Это договор на услуги разработки с американской компанией.\n\nОплата через 60 дней, все права на результат уходят клиенту.",
    parties: { items: [{ label: "Northwind Example Labs LLC", role: "заказчик" }, { label: "Juan Ejemplo Ficticio ([EMAIL-1])", role: "исполнитель" }],
      law: "право штата Нью-Йорк", court: "суды округа Нью-Йорк" },
    terms: [
      { topic: "payment", said: "Оплата в течение 60 дней после получения счёта.", clause: "2.2", quote: "Invoices are payable within 60 days of receipt." },
      { topic: "price", said: "45 в час, валюта не указана.", clause: "2.1", quote: "a fee of 45 per hour" },
      { topic: "law", said: "Право штата Нью-Йорк.", clause: "7.1", quote: "governed by the laws of the State of New York" },
    ],
    risks: [
      { severity: "high", clause: "3.1", quote: "including pre-existing materials of the Contractor", why: "Вы отдаёте и свои старые наработки.", ask: "Исключить ранее созданные материалы." },
      { severity: "high", clause: "4.1", quote: "indemnify the Client against any and all claims without limitation", why: "Ответственность без предела.", ask: "Ограничить суммой вознаграждения." },
      { severity: "medium", clause: "5.1", quote: "For three years after termination", why: "Запрет работать в отрасли три года.", ask: "Сократить до 6 месяцев и только прямых конкурентов." },
    ],
    missing: [{ what: "Валюта оплаты", why: "Сумма 45 без валюты." }, { what: "Компенсация расходов", why: "Нет порядка возмещения расходов." }],
    disagreements: [
      { clause: "2.2", quote: "Invoices are payable within 60 days of receipt.", proposed: "Invoices are payable within 15 days of receipt.",
        proposedRu: "Счета оплачиваются в течение 15 дней после получения.", reason: "60 дней — слишком долго для фрилансера." },
      { clause: "4.1", quote: "The Contractor shall indemnify the Client against any and all claims without limitation.",
        proposed: "The Contractor's total liability shall not exceed the fees paid in the preceding three months.",
        proposedRu: "Общая ответственность исполнителя не превышает вознаграждения за предыдущие три месяца.", reason: "Неограниченная ответственность несоразмерна." },
    ],
    questions: { counterparty: ["В какой валюте ставка 45 в час?"], advisor: ["Нужно ли выставлять счёт с IVA американской компании?"] },
    norms: [{ ref: "Ley 37/1992 del IVA, art. 69", why: "Место оказания услуг для клиента вне ЕС." }],
  };
}
