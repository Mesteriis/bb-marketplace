// Участок корня композиции для preflight среды (P3C-10, P3D-01c): только связывание. Поле — `section`, а не `name`:
// поле `name` в композиции сторож операций считает именем операции. В корень участок вносит то из слияний, что идёт вторым.
import { createEnvironmentPreflight } from "../adapters/bb/environment-preflight.ts";

const preflight = createEnvironmentPreflight();

export const environmentSection = { section: "environment", transports: preflight.transports };
export const environmentDiagnostics = preflight.diagnostics;
