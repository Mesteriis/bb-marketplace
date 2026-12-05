// When an invoice is due (tax audit 20, RD 1619/2012 art. 11): to a business or professional before the 16th of the
// month after the operation; to a private person at the operation. Late is a warning before the issue, never a refusal:
// a late invoice states the true dates — the operation's date is not moved to fit.
const dayText = (day: string) => day.split("-").reverse().join(".");

/** The 15th of the month after `day`. */
function deadlineOf(day: string) {
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  return month === 12 ? `${year + 1}-01-15` : `${year}-${String(month + 1).padStart(2, "0")}-15`;
}

export function issueTimingWarnings(input: { issuedOn: string; operationOn?: string | null; period: string | null; business: boolean }) {
  const { issuedOn, operationOn, period, business } = input;
  if (!operationOn) {
    return period && period < issuedOn.slice(0, 7)
      ? [`Период работ ${period} раньше месяца выпуска, а дата операции не задана: в 303 и 349 продажа идёт по дате выпуска ${dayText(issuedOn)}.`] : [];
  }
  if (business) {
    const deadline = deadlineOf(operationOn);
    return issuedOn > deadline ? [`Срок выставления — до ${dayText(deadline)} (ст. 11 RD 1619/2012: до 16-го числа месяца после операции `
      + `${dayText(operationOn)}): счёт выставляется с опозданием.`] : [];
  }
  return issuedOn > operationOn ? [`Частному лицу счёт выставляется в момент операции (ст. 11 RD 1619/2012): операция ${dayText(operationOn)}, `
    + `выпуск ${dayText(issuedOn)} — с опозданием.`] : [];
}
