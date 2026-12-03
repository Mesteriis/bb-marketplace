import { createContext, createElement as h, useContext, useState, type ChangeEvent, type SyntheticEvent } from "react";
import { maxOriginalBytes, expenseRouteSchemas, type Expense, type Original, type OriginalUpload } from "../../core/expenses/contracts.ts";
import { DocumentSearch, type DocumentSearchProps, type SearchSource } from "./document-search.ts";
import { card, field, listState, rows, useAction, type Rows } from "./controls.ts";
import { FileField } from "../kit/file-field.tsx";
import { Button } from "../kit/button.tsx";

export type { DocumentSearchProps };
export const DocumentSearchContext = createContext<DocumentSearchProps | undefined>(undefined);

export interface DocumentsProps {
  projectId: string;
  expenses: Rows<Expense>;
  originals: Rows<Original>;
  openOriginal: (original: Original) => Promise<void>;
  uploadOriginal: (value: OriginalUpload) => Promise<Original>;
  search?: DocumentSearchProps;
}

const kinds: Record<Original["kind"], string> = { invoice: "Входящий счёт", receipt: "Чек" };
const formats = "application/pdf,image/jpeg,image/png,image/webp";
const sources = { manual: "Ручное приложение", mail: "Mail · метаданные подтверждены", telegram: "Telegram · ручное приложение" };

async function encode(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 16384) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  }
  return btoa(binary);
}

export function Documents(props: DocumentsProps) {
  const search = useContext(DocumentSearchContext);
  return h(ProjectDocuments, { ...props, search: props.search ?? search, key: props.projectId });
}

function ProjectDocuments({ projectId, expenses, originals, openOriginal, uploadOriginal, search }: DocumentsProps) {
  const opening = useAction();
  const attaching = useAction();
  const [documentId, setDocumentId] = useState("");
  const [expenseId, setExpenseId] = useState("");
  const [selection, setSelection] = useState<{ source: SearchSource; label: string }>();
  const documents = rows(originals).filter(item => item.projectId === projectId);
  const expenseRows = rows(expenses).filter(item => item.projectId === projectId);
  const selected = documents.find(item => item.id === documentId);
  return h("div", { className: "ledger-records" },
    card("Документы",
      listState(originals, "Оригиналов пока нет."),
      documents.length > 0 && field("Документ", id => h("select", { id,
        value: selected?.id ?? "", disabled: opening.busy,
        onChange: (event: ChangeEvent<HTMLSelectElement>) => { setDocumentId(event.currentTarget.value); opening.clear(); },
      }, h("option", { value: "" }, "Выберите документ"),
      documents.map(item => h("option", { value: item.id, key: item.id },
        `${item.name} · ${kinds[item.kind]} · ${sources[item.provenance.kind]}`)))),
      selected && h("div", { className: "ledger-record-row" },
        h("div", null, h("strong", null, kinds[selected.kind]),
          h("small", null, sources[selected.provenance.kind]),
          h("small", null, `${selected.format} · ${selected.size} Б`)),
        h(Button, { rank: "secondary",
          type: "button", disabled: opening.busy || attaching.busy,
          onClick: () => void opening.run(async () => { await openOriginal(selected); return "Оригинал открыт."; }),
        }, "Открыть оригинал")),
      opening.feedback),
    card("Приложить документ",
      listState(expenses, "Сначала внесите расход."),
      search && expenseRows.length > 0 && h(DocumentSearch, {
        search, projectId, disabled: attaching.busy,
        onSelect: (source, label) => {
          attaching.clear();
          setSelection(source && label ? { source, label } : undefined);
        },
      }),
      h("form", { onSubmit: (event: SyntheticEvent<HTMLFormElement>) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        void attaching.run(async () => {
          if (!expenseRows.some(item => item.id === expenseId)) throw new Error("Выберите расход для документа.");
          const file = data.get("file");
          if (!(file instanceof File) || !file.size || file.size > maxOriginalBytes) {
            throw new Error("Выберите оригинал размером до 5 МиБ.");
          }
          const value = expenseRouteSchemas.expense_original_upload.input.safeParse({
            projectId, expenseId, kind: data.get("kind"), name: file.name,
            content: await encode(file), source: selection?.source ?? { kind: "manual" },
          });
          if (!value.success) throw new Error("Проверьте вид документа и имя файла.");
          const original = await uploadOriginal(value.data);
          opening.clear();
          setDocumentId(original.id);
          setSelection(undefined);
          form.reset();
          return "Оригинал приложен.";
        });
      } },
        h("fieldset", { disabled: attaching.busy || opening.busy || !expenseRows.length },
          h("div", { className: "ledger-record-fields" },
            field("Расход для документа", id => h("select", { id,
              required: true, value: expenseRows.some(item => item.id === expenseId) ? expenseId : "",
              onChange: (event: ChangeEvent<HTMLSelectElement>) => setExpenseId(event.currentTarget.value),
            }, h("option", { value: "" }, "Выберите расход"),
            expenseRows.map(item => h("option", { value: item.id, key: item.id }, `${item.supplier} · ${item.date}`)))),
            field("Вид оригинала", id => h("select", { id, name: "kind", defaultValue: "receipt" },
              Object.entries(kinds).map(([id, label]) => h("option", { value: id, key: id }, label)))),
            field("Файл оригинала", id => h(FileField, { id, name: "file", accept: formats, required: true }))),
          selection && h("div", { className: "ledger-record-row" },
            h("p", { role: "status" }, `Источник оригинала: ${selection.label}. Выберите скачанный оригинал.`),
            h(Button, { rank: "secondary", type: "button", onClick: () => setSelection(undefined) }, "Снять выбор источника")),
          h(Button, { rank: "primary", type: "submit" }, "Приложить оригинал")),
        attaching.feedback)));
}
