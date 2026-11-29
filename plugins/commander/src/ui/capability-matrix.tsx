import { Icon } from "@/components/ui/icon";
import type { ProfileView } from "../core/connection-profile.ts";
import type { CellState } from "../core/capability-matrix.ts";
import { when } from "./profile-actions.ts";
import { Btn, PfModal } from "./profile-ui.tsx";
import { WEBDAV_NOTE, WEBDAV_TIME_VALUE } from "./webdav-matrix-texts.ts";

const LABEL: Record<string, string> = {
  list: "Список", stat: "Метаданные", read: "Чтение", write: "Запись", mkdir: "Создать каталог", rename: "Переименование", remove: "Удаление",
  atomicReplace: "Атомарная замена", serverSideCopy: "Копия на сервере", seek: "Чтение с позиции", checksum: "Контрольная сумма на сервере",
  watch: "Слежение", trash: "Корзина", permissions: "Права доступа",
};

const NOTE: Record<string, string> = {
  direct_upload: "Файл пишется напрямую (до 8 МиБ одним запросом, больше — по частям), без временного объекта; итог сверяется по SHA-256.",
  prefix_marker: "Каталог — это префикс; пустой каталог хранится как ключ «имя/».",
  conditional_write: "Замена по условию If-Match; подтверждено проверкой подключения.",
  check_window: "С окном проверки: чужая запись между проверкой и записью может быть потеряна. Включено вашим согласием.",
  conditional_delete: "Удаление по условию If-Match; подтверждено проверкой подключения.",
  delete_window: "Удаление не условное: если объект изменили между проверкой и удалением, изменение потеряется.",
  needs_probe: "Нужна проверка подключения, подтвердившая условную запись; до неё возможность не объявляется.",
  server_not_atomic: "Проверка не подтвердила условную запись, а согласия на окно проверки нет — запись отказана.",
  ...WEBDAV_NOTE,
  temp_rename: "Файл пишется во временный файл рядом и публикуется переименованием; без замены сервер отказывает атомарно.",
  rename_atomic: "Переименование атомарно на сервере; без замены существующее имя не затирается.",
  replace_window: "Замена — переименование с заменой на сервере, но версия цели сверяется отдельным запросом перед ним: если цель изменили между сверкой и заменой, изменение потеряется. Включено вашим согласием.",
  replace_needs_consent: "У SMB нет условного переименования, поэтому замена существующего файла отказана, пока вы не разрешите окно проверки в профиле.",
  remove_window: "Версия проверяется непосредственно перед удалением: изменение между проверкой и удалением может потеряться.",
  no_server_copy: "Копия на сервере не объявляется (Samba вернула пустую копию).",
  needs_mdtm: "Чтение с позиции — REST. Чтение с проверкой версии требует MDTM: на сервере без него копирование отсюда отказывает (changed_since_plan: время файла неточно и версию не доказывает).",
  ftp_consent_needed: "Запись, удаление и переименование на FTP идут с окном проверки (STOR и RNTO заменяют молча): без вашего согласия возможность не объявляется.",
  ftp_no_atomic: "У FTP нет атомарной замены: замена существующего файла отказывает (capability_atomicReplace).",
  move_is_copy: "Пакетное переименование отказывает (capability_rename). Перемещение работает: копия, затем удаление источника после подтверждённой публикации.",
};

const TIME_LABEL = { version: "Версия цели", precision: "Точность времени", copy_time: "Время после копии" } as const;
const TIME_VALUE: Record<string, string> = {
  time_size: "нет: размер и время", ns_100: "100 нс", kept_set_before_rename: "время источника ставится до публикации",
  none: "нет: FTP не даёт версии, цель доказывается размером и временем", min_or_s: "минута по списку (без зоны, порядка не доказывает); секунда по MDTM, если он есть",
  kept_by_mdtm: "сохраняется командой MFMT или MDTM с контрольным чтением; без подтверждения — «неизвестно»",
  etag: "ETag объекта", s_or_ns: "1 с; время, сохранённое при копии, — до наносекунд",
  kept_in_metadata: "сохраняется в x-amz-meta-mtime", not_kept: "не сохраняется: копия получит время записи",
  not_checked: "не проверено: сверка по времени будет «неизвестно», пока нет проверки подключения",
  ...WEBDAV_TIME_VALUE,
};
const CELL: Record<CellState, { icon: string; text: string }> = {
  yes: { icon: "Check", text: "есть" }, conditional: { icon: "AlertTriangle", text: "условно" }, no: { icon: "Minus", text: "нет" },
};

/** The capability matrix of one profile: what the planner will allow on this endpoint. */
export function CapabilityDialog({ profile, close }: { profile: ProfileView; close: () => void }) {
  const matrix = profile.matrix ?? null;
  const notes: string[] = [];
  const mark = (note: string | null) => {
    if (note === null) return null;
    let index = notes.indexOf(note);
    if (index < 0) index = notes.push(note) - 1;
    return <sup className="pf-fn">{index + 1}</sup>;
  };
  return <PfModal title={`Матрица возможностей · ${profile.name}`} subtitle="Что Commander разрешит на этом подключении" icon="ListTodo" wide close={close}
    footer={<Btn variant="primary" kbd="Esc" onClick={close}>Закрыть</Btn>}>
    {matrix === null ? <p className="pf-hint">Провайдер этого протокола ещё не подключён: матрица появится вместе с ним.</p> : <>
      <table className="pf-matrix" aria-label="Матрица возможностей">
        <thead><tr><th>Возможность</th><th>{profile.name}</th></tr></thead>
        <tbody>
          {matrix.rows.map(({ capability, cell }) => <tr key={capability}>
            <td>{LABEL[capability]} <span className="pf-mono pf-hint">{capability}</span></td>
            <td><span className="pf-cap" data-state={cell.state}><Icon name={CELL[cell.state].icon} />{CELL[cell.state].text}{mark(cell.note)}</span></td>
          </tr>)}
          <tr className="pf-matrix-sep"><th colSpan={2}>Сверка и время</th></tr>
          {matrix.time.map((row) => <tr key={row.id}><td>{TIME_LABEL[row.id]}</td><td>{TIME_VALUE[row.value] ?? row.value}{row.at ? ` · проверено ${when(row.at)}` : ""}</td></tr>)}
        </tbody>
      </table>
      <ol className="pf-footnotes">{notes.map((note) => <li key={note}>{NOTE[note]}</li>)}</ol>
      <p className="pf-hint"><strong>Что значит «нет».</strong> Планировщик не строит план, а раннер не стартует шаг, если возможности нет: ответ — unsupported с причиной capability_&lt;имя&gt;.</p>
    </>}
  </PfModal>;
}
