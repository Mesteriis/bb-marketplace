import { useState } from "react";
import { useAction } from "../expense-reconciliation/controls.ts";
import { Button } from "../kit/button.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { syncSummary, type ZenmoneyTabProps } from "./index.tsx";

/** Keys of the owner's ZenMoney application, the return address to register, and the connection's actions. */
export function ConnectionTab(props: ZenmoneyTabProps) {
  const { status } = props.view;
  const [key, setKey] = useState("");
  const [secret, setSecret] = useState("");
  const [redirect, setRedirect] = useState(status.redirectUri);
  const [personal, setPersonal] = useState("");
  const tokenAction = useAction();
  const address = useAction();
  const keys = useAction();
  const actions = useAction();
  const canSync = status.connected && !status.needsReconnect;
  return <div className="ledger-zenmoney-tab">
    <section className="ledger-zenmoney-block" aria-labelledby="zenmoney-actions">
      <h2 id="zenmoney-actions">Доступ к ZenMoney</h2>
      <p className="ledger-zenmoney-muted">{canSync
        ? "Синхронизация идёт раз в час; кнопкой — сразу. Отключение удаляет токены, операции и сопоставления остаются."
        : status.configured ? "Откроется страница ZenMoney: разрешите доступ, затем вернитесь в Ledger."
          : "Два способа: готовый токен доступа ниже или ключ и секрет приложения, выданные ZenMoney по заявке."}</p>
      <div className="ledger-zenmoney-actions">
        {canSync && <Button rank="primary" disabled={actions.busy || status.running}
          onClick={() => actions.run(async () => syncSummary(await props.sync()))}>Синхронизировать сейчас</Button>}
        {(!status.connected || status.needsReconnect) && <Button rank="primary" disabled={actions.busy || !status.configured}
          onClick={() => actions.run(async () => {
            await props.connect();
            return "Страница ZenMoney открыта в браузере. После разрешения вернитесь сюда.";
          })}>Подключить ZenMoney</Button>}
        {status.connected && <Button rank="quiet" disabled={actions.busy}
          onClick={() => actions.run(async () => {
            await props.disconnect();
            return "ZenMoney отключён: токены удалены, данные сохранены.";
          })}>Отключить</Button>}
      </div>
      {actions.feedback}
    </section>
    <section className="ledger-zenmoney-block" aria-labelledby="zenmoney-token">
      <h2 id="zenmoney-token">Готовый токен доступа</h2>
      <p className="ledger-zenmoney-muted">Без своего приложения: вставьте токен доступа ZenMoney. Ledger проверит его одним запросом
        и сохранит в Credential Vault BB; в базе, журнале и копиях его нет. {status.method === "token"
          ? "Сейчас подключено этим способом; новый токен заменит прежний." : ""}</p>
      <form className="ledger-zenmoney-form" aria-label="Готовый токен ZenMoney" onSubmit={event => {
        event.preventDefault();
        const value = personal.trim();
        // The value leaves the screen's state at once, whatever ZenMoney answers.
        setPersonal("");
        void tokenAction.run(async () => {
          await props.connectToken(value);
          return "ZenMoney подключён готовым токеном.";
        });
      }}>
        <FieldGrid>
          <Field wide label="Токен доступа">{control => <input {...control} type="password" value={personal} autoComplete="off"
            spellCheck={false} maxLength={4096} onChange={event => setPersonal(event.target.value)} />}</Field>
        </FieldGrid>
        <div className="ledger-zenmoney-actions">
          <Button rank={status.connected ? "secondary" : "primary"} type="submit" disabled={tokenAction.busy || !personal.trim()}>
            Подключить токеном</Button>
        </div>
      </form>
      {tokenAction.feedback}
    </section>
    <section className="ledger-zenmoney-block" aria-labelledby="zenmoney-app">
      <h2 id="zenmoney-app">Приложение ZenMoney</h2>
      <p className="ledger-zenmoney-muted">Ключ и секрет хранятся в Credential Vault BB. Ledger не показывает их и не кладёт в базу,
        журнал и резервные копии. {status.configured ? "Ключи сохранены; новые заменят прежние." : ""}</p>
      <form className="ledger-zenmoney-form" aria-label="Ключи приложения ZenMoney" onSubmit={event => {
        event.preventDefault();
        void keys.run(async () => {
          await props.saveApp(key.trim(), secret.trim());
          setKey("");
          setSecret("");
          return "Ключи сохранены в Credential Vault.";
        });
      }}>
        <FieldGrid>
          <Field label="Consumer key">{control => <input {...control} value={key} autoComplete="off" spellCheck={false} maxLength={256}
            onChange={event => setKey(event.target.value)} />}</Field>
          <Field label="Consumer secret">{control => <input {...control} type="password" value={secret} autoComplete="new-password"
            maxLength={512} onChange={event => setSecret(event.target.value)} />}</Field>
        </FieldGrid>
        <div className="ledger-zenmoney-actions">
          <Button rank={status.configured ? "secondary" : "primary"} type="submit" disabled={keys.busy || !key.trim() || !secret.trim()}>
            Сохранить ключи</Button>
        </div>
      </form>
      {keys.feedback}
    </section>
    <section className="ledger-zenmoney-block" aria-labelledby="zenmoney-redirect">
      <h2 id="zenmoney-redirect">Адрес возврата</h2>
      <p className="ledger-zenmoney-muted">ZenMoney после разрешения отправляет браузер на адрес из заявки. Если там указан
        перенаправитель (ZenMoney не принимает localhost), он должен отвечать 302 на адрес Ledger с той же строкой запроса.</p>
      <form className="ledger-zenmoney-form" aria-label="Адрес возврата ZenMoney" onSubmit={event => {
        event.preventDefault();
        void address.run(async () => {
          await props.setRedirect(redirect.trim());
          return "Адрес возврата сохранён.";
        });
      }}>
        <FieldGrid>
          <Field wide label="Адрес возврата (как в заявке)" hint={status.redirectCustom ? "Указан вами."
            : "Сейчас — адрес Ledger; замените, если в заявке другой."}>{control =>
            <input {...control} type="url" value={redirect} maxLength={500} spellCheck={false} autoComplete="off"
              onChange={event => setRedirect(event.target.value)} />}</Field>
          <Field wide label="Адрес Ledger (сюда приходит браузер)" hint="На него перенаправитель отвечает 302.">{control =>
            <span className="ledger-zenmoney-copy">
              <input {...control} readOnly value={status.callbackUri} onFocus={event => event.currentTarget.select()} />
              <Button rank="secondary" onClick={() => address.run(async () => {
                await props.copy(status.callbackUri);
                return "Адрес Ledger скопирован.";
              })}>Копировать</Button>
            </span>}</Field>
        </FieldGrid>
        <div className="ledger-zenmoney-actions">
          <Button rank="secondary" type="submit" disabled={address.busy || !redirect.trim() || redirect.trim() === status.redirectUri}>
            Сохранить адрес</Button>
          {status.redirectCustom && <Button rank="quiet" disabled={address.busy} onClick={() => address.run(async () => {
            await props.setRedirect(null);
            setRedirect(status.callbackUri);
            return "Адрес возврата — снова адрес Ledger.";
          })}>Вернуть адрес Ledger</Button>}
        </div>
      </form>
      {address.feedback}
    </section>
  </div>;
}
