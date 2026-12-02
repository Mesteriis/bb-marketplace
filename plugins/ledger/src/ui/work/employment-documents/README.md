# Подключение к карточке клиента

В `src/ui/work/index.tsx` вставьте `EmploymentDocuments` внутри карточки
ветки `screen === "clients"` при выбранном клиенте и доступе владельца к
`registry`. Импортируйте компонент из `./employment-documents/index.tsx`.
Передайте `clientId={client.id}`, список `contracts` и привязанную к текущему
сеансу функцию `call(method, input, signal)`. Транспорт оболочки добавляет токен
владельца. При смене сеанса оболочка должна размонтировать карточку.

В `contracts` передайте пары `{ id, reference }` выбранного клиента, для
которых `registry.settlementForContract({ clientId, contractId })` возвращает
`contour: "employment"`. Передайте пустой список, если таких договоров нет.
Сервер проверяет принадлежность и контур независимо от списка в интерфейсе.
Отмена загрузки списка и скачивания привязана к смене клиента или транспорта.

Операции зарегистрированы в существующем скоупе `registry`.

| Метод | Параметры | Результат |
| --- | --- | --- |
| `registry.employment.upload` | `{ id, clientId, contractId, type, year, month?, name, contentType, contentBase64 }` | Метаданные документа и SHA‑256 |
| `registry.employment.list` | `{ clientId, type?, year?, after?, limit? }` | `{ items, next }`, где `next` равен курсору или `null` |
| `registry.employment.file` | `{ id, clientId, contractId }` | `{ contentBase64 }` |

Для `payslip` год и месяц обязательны. Для `taxCertificate` передаётся только
год. `id` различает оригиналы, включая несколько документов за один период.
Новый оригинал с уже занятым идентификатором возвращает `conflict`.
В списке доступны документы договоров с текущей настройкой `employment`.
При смене контура уже сохранённые оригиналы сохраняются в резервной копии и
становятся недоступны через операции трудовых документов.
