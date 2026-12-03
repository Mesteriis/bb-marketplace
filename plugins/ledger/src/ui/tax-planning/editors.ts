import { createElement as h, useState, type ChangeEvent, type FormEvent } from "react";
import { profile as profileSchema, scenario as scenarioSchema, type Profile, type Scenario } from "../../core/tax-planning/model.ts";
import { euroMinor, field, fieldValue, option, profileLabel, useAction, useWriteId } from "./controls.ts";
import { DateField } from "../kit/date-field.tsx";
import { Button } from "../kit/button.tsx";
import { Disclosure } from "../kit/disclosure.tsx";

export function ProfileConfirmation({ profiles, save, busy }: {
  profiles: readonly Profile[];
  save: (profile: Profile) => Promise<void>;
  busy: boolean;
}) {
  const [id, setId] = useState("");
  const draft = profiles.find(profile => profile.id === id);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft) return;
    const data = new FormData(event.currentTarget);
    void save({
      ...draft,
      verification: {
        checkedOn: fieldValue(data, "checkedOn"),
        gestor: fieldValue(data, "gestor"),
        reference: fieldValue(data, "reference"),
      },
    });
  }
  return h(Disclosure, { label: "Подтверждение gestoría" },
    profiles.length === 0 ? h("p", null, "Нет профилей, ожидающих подтверждения.") :
      h("form", { onSubmit: submit, className: "ledger-tax-form" },
        h("p", null, "Укажите дату и основание уже полученного подтверждения режима."),
        h("fieldset", { disabled: busy, className: "ledger-tax-fields" },
          field("Профиль для подтверждения", id => h("select", {
              id, value: draft?.id ?? "", required: true,
            onChange: (event: ChangeEvent<HTMLSelectElement>) => setId(event.currentTarget.value),
          }, option("", "Выберите профиль"), ...profiles.map(item => option(item.id, profileLabel(item)))),
          ),
          h("div", { className: "ledger-tax-fields", key: draft?.id },
            field("Дата подтверждения", id => h(DateField, { id, name: "checkedOn", required: true })),
            field("Gestoría", id => h("input", { id, name: "gestor", maxLength: 500, required: true })),
            field("Основание подтверждения", id => h("input", { id, name: "reference", maxLength: 500, required: true })),
          ),
          h("div", null, h(Button, { rank: "secondary", type: "submit", disabled: !draft }, "Сохранить подтверждение")),
        ),
      ),
  );
}

export function ScenarioEditor({ taxpayerId, newId, busy, save }: {
  taxpayerId: string;
  newId(): string;
  busy: boolean;
  save(input: Scenario): Promise<void>;
}) {
  const action = useAction();
  const writeId = useWriteId(newId);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    void action.run(async () => {
      const income = fieldValue(data, "income");
      const expenses = fieldValue(data, "expenses");
      if (!income && !expenses) throw new Error("Укажите изменение доходов или расходов.");
      const input = {
        taxpayerId, reason: fieldValue(data, "reason"),
        ...(income ? { incomeDeltaMinor: euroMinor(income) } : {}),
        ...(expenses ? { expenseDeltaMinor: euroMinor(expenses) } : {}),
      };
      const validated = scenarioSchema.safeParse({ ...input, id: writeId.idFor(input) });
      if (!validated.success) throw new Error("Укажите основание сценария и проверьте суммы.");
      await save(validated.data);
      writeId.clear();
      form.reset();
      return "Сценарий сохранён.";
    });
  }
  return h(Disclosure, { label: "Новый сценарий доходов и расходов" },
    h("form", { onSubmit: submit, className: "ledger-tax-form" },
      h("p", null, "Для прямой оценки IRPF укажите, на сколько изменятся доходы и расходы. Отрицательная сумма уменьшает показатель."),
      h("fieldset", { disabled: busy || action.busy, className: "ledger-tax-fields" },
        field("Описание сценария", id => h("input", { id, name: "reason", required: true, maxLength: 500 })),
        field("Изменение доходов, €", id => h("input", { id, name: "income", inputMode: "decimal", maxLength: 34 })),
        field("Изменение расходов, €", id => h("input", { id, name: "expenses", inputMode: "decimal", maxLength: 34 })),
        h("div", null, h(Button, { rank: "secondary", type: "submit" }, "Сохранить сценарий")),
      ),
      action.feedback,
    ),
  );
}

export function verifiedProfile(input: Profile) {
  const parsed = profileSchema.safeParse(input);
  if (!parsed.success) throw new Error("Укажите дату, gestoría и основание подтверждения.");
  return parsed.data;
}
