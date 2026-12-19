// Композиция application (P3B-02, T203 F-09): один реестр операций с закрытым словарём действий права, проверка права
// и `execute`. Только регистрации (ADR-0007 п.3): ветвления — в `src/core/application`. Подключает server.ts (P3D-01).
import { createApplication } from "../core/application/execute.ts";
import { createOperationRegistry } from "../core/application/registry.ts";
import { createPermissionGuard, type GuardDeps } from "../core/application/permissions/guard.ts";
import { PERMISSION_ACTIONS } from "../core/application/permissions/vocab.ts";
import type { UnitOfWork } from "../core/storage/unit-of-work.ts";

export interface ApplicationCompositionDeps extends GuardDeps {
  readonly uow: UnitOfWork;
  readonly originNodeId: string;
  readonly now: () => number;
  readonly newId: () => string;
  readonly reportPersistFailure: (failure: { readonly name: string; readonly code: string }) => void;
}

export const composeApplication = (deps: ApplicationCompositionDeps) =>
  ((registry, permissions) => ({
    /** Регистрирует операцию; действие — только из словаря. После `ready()` — отказ. */
    registerOperation: registry.registerOperation,
    /** Закрывает регистрацию: вызывается после старта. */
    ready: registry.seal,
    permissions,
    application: createApplication({
      uow: deps.uow, registry, guard: permissions.forExecute, originNodeId: deps.originNodeId, now: deps.now, newId: deps.newId,
      reportPersistFailure: deps.reportPersistFailure,
    }),
  }))(createOperationRegistry({ actions: PERMISSION_ACTIONS }), createPermissionGuard(deps));
