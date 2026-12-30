// P3D-01e (D813, D820): граница субъекта одного запуска — один объект на процесс. Только связывание. Значения, которых пока
// нет, — одно поле фабрики на каждое: перечень провайдеров (P3B-15), серверная криптография (P3C-06). Постоянный
// идентификатор исполнителя подаётся (P3D-11).
import type { SubjectContext, SubjectParts } from "../adapters/bb/imperium-start.ts";
import { envModeOf, OWNER_ID, subjectParts } from "../adapters/bb/owner-subject.ts";
import type { ServerCryptoPort } from "../core/application/assurance/crypto-port.ts";
import type { SubjectConfig } from "../core/application/subject.ts";
import { composeSubjectBoundary } from "./application.ts";

export interface OwnerWiring {
  readonly crypto: ServerCryptoPort | null;
  readonly actorIdOf: SubjectConfig["actorIdOf"];
  readonly attestedProviders: SubjectConfig["attestedProviders"];
}

export const ownerSubject = (wiring: OwnerWiring) => (context: SubjectContext): SubjectParts =>
  subjectParts(context, wiring.crypto, composeSubjectBoundary({
    nodeId: context.nodeId, ownerId: OWNER_ID, envMode: envModeOf(context), panelUnsigned: true,
    actorIdOf: wiring.actorIdOf, attestedProviders: wiring.attestedProviders,
  }));
