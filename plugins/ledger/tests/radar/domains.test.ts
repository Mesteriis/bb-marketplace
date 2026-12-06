// «Фискальный радар» R3: the owner's allowed domains — only a domain name, punycode for IDN, never an IP or localhost;
// the built-in ones carry their reason and cannot be removed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { builtinDomains, domainPreview, radarDomains, readOwnerDomain } from "../../src/core/radar/sources.ts";
import { radarSettings, defaultRadarSettings } from "../../src/core/radar/contract.ts";

const error = (text: string, owned: string[] = []) => {
  const read = readOwnerDomain(text, owned);
  return read.ok ? `ok:${read.domain}` : read.error;
};

test("домен владельца: только имя; схема, путь, порт, userinfo, IP и localhost — отказ; IDN — punycode", () => {
  assert.equal(error("  Gencat.CAT. "), "ok:gencat.cat");
  assert.equal(error("https://gencat.cat"), "Только имя домена, без схемы (https://).");
  assert.equal(error("gencat.cat/ca/tramits"), "Только имя домена, без пути и параметров.");
  assert.equal(error("gencat.cat?x=1"), "Только имя домена, без пути и параметров.");
  assert.equal(error("gencat.cat:8443"), "Только имя домена, без порта.");
  assert.equal(error("user@gencat.cat"), "Только имя домена, без имени пользователя.");
  assert.equal(error("192.168.1.10"), "IP-адрес нельзя: только имя домена.");
  assert.equal(error("0x7f.1"), "IP-адрес нельзя: только имя домена.");
  assert.equal(error("[::1]"), "IP-адрес нельзя: только имя домена.");
  assert.equal(error("localhost"), "localhost нельзя: только публичный домен.");
  assert.equal(error("radar.localhost"), "localhost нельзя: только публичный домен.");
  assert.equal(error("ajuntament-sintètic.cat"), "ok:xn--ajuntament-sinttic-5vb.cat");
  assert.equal(error("пример.рф"), "ok:xn--e1afmkfd.xn--p1ai");
  assert.equal(error("intranet"), "Некорректное имя домена: нужны метки через точку, например gencat.cat.");
  assert.equal(error(""), "Введите имя домена.");
  assert.equal(error("agaur.gencat.cat"), "Уже разрешён: встроенный домен agaur.gencat.cat.");
  assert.equal(error("sede.boe.es"), "Уже разрешён: входит во встроенный домен boe.es.");
  assert.equal(error("gencat.cat", ["gencat.cat"]), "Уже добавлен.");
  assert.equal(error("bcn.cat", Array.from({ length: 20 }, (_, index) => `d${index}.cat`)), "Не больше 20 своих доменов.");
});

test("предпросмотр: принимаются сам домен и поддомены, только https на стандартном порту", () => {
  assert.deepEqual(domainPreview("gencat.cat"), ["https://gencat.cat/…", "https://<поддомен>.gencat.cat/…"]);
});

test("встроенные домены — с обоснованием у каждого; настройки принимают punycode и не принимают IP и localhost", () => {
  assert.deepEqual(builtinDomains.map(row => row.domain), radarDomains);
  for (const row of builtinDomains) assert.ok(row.reason.length >= 10, row.domain);
  assert.equal(builtinDomains.find(row => row.domain === "agaur.gencat.cat")!.reason,
    "AGAUR — стипендии и гранты для студентов вузов Каталонии, их bases и convocatorias");
  const parse = (domains: string[]) => radarSettings.safeParse({ ...defaultRadarSettings, domains }).success;
  assert.deepEqual([parse(["xn--e1afmkfd.xn--p1ai"]), parse(["192.168.1.10"]), parse(["localhost"]), parse(["radar.localhost"])], [true, false, false, false]);
});

test("общий суффикс (gob.es, co.uk, github.io…) не принимается ни экраном, ни сервером; встроенные и gencat.cat проходят", async () => {
  const { publicSuffix, keptOwnerDomains } = await import("../../src/core/radar/sources.ts");
  for (const domain of ["gob.es", "com.es", "org.es", "nom.es", "edu.es", "co.uk", "org.uk", "gov.uk", "github.io", "gitlab.io", "pages.dev", "web.app", "blogspot.com"]) {
    assert.equal(error(domain), `Это общий суффикс (${domain}): так разрешились бы все сайты под ним. Укажите домен организации.`, domain);
  }
  assert.equal(error("net.es"), "Это общий суффикс (net.es): так разрешились бы все сайты под ним. Укажите домен организации.");
  assert.equal(error("cat"), "Некорректное имя домена: нужны метки через точку, например gencat.cat.");
  assert.deepEqual([error("gencat.cat"), error("ajuntament.gob.es"), error("example.co.uk")], ["ok:gencat.cat", "ok:ajuntament.gob.es", "ok:example.co.uk"]);
  for (const domain of radarDomains) assert.equal(publicSuffix(domain), false, domain);
  const parse = (domains: string[]) => radarSettings.safeParse({ ...defaultRadarSettings, domains }).success;
  assert.deepEqual([parse(["gencat.cat"]), parse(["gob.es"]), parse(["github.io"]), parse(["sede.boe.es"]), parse(["gencat.cat", "gencat.cat"]),
    parse(["Gencat.cat"])], [true, false, false, false, false, false]);
  // Settings stored before the check keep the rest: only the domains that no longer pass are dropped.
  assert.deepEqual(keptOwnerDomains(["gencat.cat", "github.io", "sede.boe.es", "gencat.cat", 7]), ["gencat.cat"]);
});
