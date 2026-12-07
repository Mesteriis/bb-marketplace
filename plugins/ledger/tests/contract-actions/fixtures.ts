// A termination package of `servicesText` that an honest agent would send: references in the contract, dates in time.
export function honestPackage(requestId: string) {
  return {
    requestId,
    document: { title: "Notice of Termination", language: "en",
      text: "Dear Northwind Example Labs LLC,\n\nUnder clause 6.1 of the Software Development Services Agreement, the Contractor hereby gives 90 days notice of termination. The Agreement terminates on 31 March 2027.\n\nJuan Ejemplo Ficticio" },
    translationRu: "Уважаемая Northwind Example Labs LLC,\n\nПо пункту 6.1 договора на услуги разработки исполнитель уведомляет о расторжении за 90 дней. Договор прекращается 31 марта 2027 года.\n\nJuan Ejemplo Ficticio",
    references: [{ clause: "6.1", quote: "The Contractor may terminate with 90 days notice." }],
    checklist: [
      { step: "Отправить уведомление клиенту", who: "Вы", where: "Northwind Example Labs LLC, адрес из договора", form: "письмо по e-mail и заказным письмом", until: "2026-12-31" },
      { step: "Получить подтверждение получения", who: "Вы", where: "ответ клиента", form: "e-mail", until: null },
    ],
    consequences: [{ what: "Работы до 31.03.2027 оплачиваются по ставке 45 в час", clause: "2.1" },
      { what: "Запрет на конкуренцию действует три года после расторжения", clause: "5.1" }],
  };
}
