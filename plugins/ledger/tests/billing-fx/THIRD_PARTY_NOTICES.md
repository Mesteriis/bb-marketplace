# Календарь MacTower

`russian-work-calendar-2026.json` — побайтовая копия публичного набора данных
`src/MacTowerWorkTracking/Resources/russian-work-calendar-2026.json` из MacTower,
ревизия `317eeafb433fcb38e17f029f08bcc891d889d410`.
SHA-256 файла — `9d7e5443022aec9fbe9252645070a5500cb94744009f98e8748456b917cd7176`.

`importMacTowerCalendar` принимает разобранный JSON ресурса версии 1 и явное
подтверждение полноты таблицы исключений. Принимающая сторона проверяет исходный
файл до передачи разобранного значения. В формате MacTower отсутствие даты в
`days` означает обычный график: суббота и воскресенье выходные, будни рабочие.
Указанное исключение имеет приоритет, в том числе перенос на выходной.
Локальный путь нужен только для сверки копии при разработке. Проверки Ledger
используют приложенный ресурс.

MIT License

Copyright (c) 2026 MacTower contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
