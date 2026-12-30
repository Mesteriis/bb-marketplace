// Композиция application (P3B-02, T203 F-09): один реестр операций с закрытым словарём действий права, проверка права
// и `execute`. Только регистрации (ADR-0007 п.3): ветвления — в `src/core/application`. Подключает server.ts (P3D-01).
import { ownerVerifier } from "../core/application/assurance/owner-confirmation.ts";
import type { VerifierDeps } from "../core/application/assurance/owner-proof.ts";
import { createApplication, type OwnerProofDeps } from "../core/application/execute.ts";
import { createSnapshotLoader, ownNodeId } from "../core/application/ops/snapshot.ts";
import { createProfileLayers } from "../core/application/profile-layers.ts";
import { readAuthority } from "../core/organization/published-authority.ts";
import { createOperationRegistry } from "../core/application/registry.ts";
import { createPermissionGuard, type GuardDeps } from "../core/application/permissions/guard.ts";
import { PERMISSION_ACTIONS } from "../core/application/permissions/vocab.ts";
import { createSubjectBoundary, type SubjectBoundary, type SubjectBoundaryDeps } from "../core/application/transports/actor-resolution.ts";
import type { UnitOfWork } from "../core/storage/unit-of-work.ts";

export interface ApplicationCompositionDeps extends GuardDeps {
  readonly uow: UnitOfWork;
  readonly originNodeId: string;
  readonly now: () => number;
  readonly newId: () => string;
  readonly reportPersistFailure: (failure: { readonly name: string; readonly code: string }) => void;
  /** Экземпляр из `composeSubjectBoundary`; без него свидетельства не принимаются. */
  readonly boundary?: SubjectBoundary;
  readonly ownerProof?: OwnerProofDeps;
}

/**
 * Единственное место, где создаётся экземпляр границы субъекта (P3B-05d). Один и тот же объект получают все потребители
 * свидетельств и регистрации транспортов.
 */
export const composeSubjectBoundary = (deps: SubjectBoundaryDeps): SubjectBoundary => createSubjectBoundary(deps);

/**
 * Способности по именам (P3B-05c). Регистрации транспортов получают только `transports`, модуль оркестрации — свою связанную
 * функцию: имя политики в ней зашито. От кода того же процесса, обходящего композицию, это не защищает (ADR-0011 §1а).
 */
export const composeCapabilities = (boundary: SubjectBoundary) => Object.freeze({
  transports: boundary.evidence,
  scheduler: () => boundary.automation("scheduler"),
  commissar: () => boundary.automation("commissar"),
  reconcile: () => boundary.automation("reconcile"),
  pipeline: () => boundary.automation("pipeline"),
  peer: (credential: unknown) => boundary.peer(credential),
});

export const composeApplication = (deps: ApplicationCompositionDeps) =>
  ((registry, permissions) => ({
    /** Регистрирует операцию; действие — только из словаря. После `ready()` — отказ. */
    registerOperation: registry.registerOperation,
    /** Закрывает регистрацию: вызывается после старта. */
    ready: registry.seal,
    permissions,
    application: createApplication({
      uow: deps.uow, registry, guard: permissions.forExecute, originNodeId: deps.originNodeId, now: deps.now, newId: deps.newId,
      reportPersistFailure: deps.reportPersistFailure, boundary: deps.boundary, ownerProof: deps.ownerProof,
    }),
  }))(createOperationRegistry({ actions: PERMISSION_ACTIONS }), createPermissionGuard(deps));

/**
 * Загрузчик снимка права рабочей сборки (P6A-12, D739): слои по основанию из опубликованной ревизии профиля. Узел
 * контроллера — свой (D946): без него `review.verify` и `acceptance.record` не проходят ни у кого.
 */
export const loadProfileSnapshot = createSnapshotLoader({ controllerOf: ownNodeId, profileLayers: createProfileLayers({ readAuthority }) });

/** Связывается при запуске. Обработчики выпуска здесь не регистрируются. */
export const composeOwnerVerifier = (deps: VerifierDeps & { readonly now: () => number }) =>
  ownerVerifier(deps, deps.now);
