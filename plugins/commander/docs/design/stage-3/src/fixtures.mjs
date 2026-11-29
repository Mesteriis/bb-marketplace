export const packages = [
  {name:"Разбор бинарников", id:"local.binary-viewer", version:"1.4.0", source:"Git · v1.4.0", location:"https://git.example.test/commander/binary-viewer.git · v1.4.0", status:"enabled", api:"1.x", rights:"Чтение через host.read", contribution:"Просмотрщик · ELF, Mach-O, PE · приоритет 100", previous:"1.3.2"},
  {name:"Просмотр исходников", id:"local.source-viewer", version:"1.2.1", source:"Каталог", location:"/srv/commander-packages/source-viewer", status:"enabled", api:"1.x", rights:"Чтение через host.read", contribution:"Просмотрщик · исходный код · приоритет 100"},
  {name:"Файлы Git", id:"local.git-files", version:"0.9.0", source:"Архив .tgz", location:"/srv/commander-packages/git-files.tgz", status:"disabled", api:"1.x", rights:"Файлы и процессы хоста", contribution:"Провайдер git-tree · только чтение"},
  {name:"Просмотр базы", id:"local.db-viewer", version:"2.0.0", source:"Git · v2.0.0", location:"https://git.example.test/commander/db-viewer.git · v2.0.0", status:"incompatible", api:"2.x", rights:"Чтение через host.read", contribution:"Просмотрщик · SQLite · приоритет 80"},
  {name:"Просмотр метаданных", id:"local.metadata-viewer", version:"0.7.2", source:"Архив .zip", location:"/srv/commander-packages/metadata-viewer.zip", status:"crashed", api:"1.x", rights:"Чтение через host.read", contribution:"Просмотрщик · метаданные · приоритет 50"},
  {name:"Разбор объектов", id:"local.object-viewer", version:"1.0.0", source:"Каталог", location:"/srv/commander-packages/object-viewer", status:"modified", api:"1.x", rights:"Чтение через host.read", contribution:"Просмотрщик · объектные файлы · приоритет 80"},
  {name:"Просмотр журналов", id:"local.log-viewer", version:"0.4.0", source:"Архив .tgz", location:"/srv/commander-packages/log-viewer.tgz", status:"installing", api:"1.x", rights:"Чтение через host.read", contribution:"Просмотрщик · журналы · приоритет 80"}
];

export const states = {
  enabled:["Включено","good"], disabled:["Отключено",""], incompatible:["Несовместимо","warn"],
  crashed:["Сбой","bad"], modified:["Изменено","warn"], installing:["Устанавливается","info"]
};

export const sources = {
  directory:["Каталог","Путь к каталогу на сервере Commander","/srv/commander-packages/elf-summary"],
  archive:["Архив","Путь к архиву на сервере Commander","/srv/commander-packages/elf-summary.tgz"],
  git:["Git","URL репозитория","https://git.example.test/commander/elf-summary.git"]
};

export const refusals = [
  ["Manifest","Обязательное поле id отсутствует."],
  ["Путь с ..","Элемент ../viewer выходит за пределы пакета."],
  ["Абсолютный путь","Элемент /opt/viewer задан абсолютным путём."],
  ["Символическая ссылка","bin/viewer ссылается за пределы пакета."],
  ["Лимит пакета","Превышен лимит количества файлов или распакованного объёма."],
  ["Платформа","В пакете нет бинаря для darwin-arm64."],
  ["Повтор id","Расширение local.binary-viewer уже установлено. Для новой версии используйте «Обновить»."],
  ["Повтор kind","Вид провайдера git-tree уже зарегистрирован другим расширением."]
];

export const failures = {
  timeout:["Просмотрщик не ответил вовремя","Откройте файл встроенным просмотром или повторите запрос."],
  crashed:["Процесс просмотрщика завершился","Откройте файл встроенным просмотром. Сведения о сбое доступны владельцу в журнале."],
  protocol_error:["Просмотрщик нарушил протокол","Commander остановил процесс. Откройте файл встроенным просмотром."],
  disabled:["Просмотрщик отключён","Выберите другой просмотрщик или откройте файл встроенным просмотром."],
  modified:["Файлы просмотрщика изменились","Откройте файл встроенным просмотром. Повторный запуск требует подтверждения владельца в «Расширениях»."]
};
