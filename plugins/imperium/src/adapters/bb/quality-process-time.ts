import { constants } from "node:fs";
import { access, open } from "node:fs/promises";

const TIME = "/usr/bin/time";
const REPORT = /^(?:Command (?:exited with non-zero status|terminated by signal) \d+\r?\n)?real \d+(?:\.\d+)?\r?\nuser (\d+(?:\.\d+)?)\r?\nsys (\d+(?:\.\d+)?)\r?\n?$/u;

/** Отчёт time идёт в отдельный файл. Команда сохраняет оба своих потока, локаль и код завершения. */
const WRAPPER = `report=$1
shift
exec 3>&2
LC_ALL=C exec /usr/bin/time -p /bin/sh -c '
  if [ "$1" = x ]; then export LC_ALL="$2"; else unset LC_ALL; fi
  shift 2
  exec "$@" 2>&3 3>&-
' imperium-command "\${LC_ALL+x}" "\${LC_ALL-}" "$@" 2>"$report"`;

export function cpuTimeCommand(command: { file: string; args: string[] }, report: string) {
  return { file: "/bin/sh", args: ["-c", WRAPPER, "imperium-time", report, command.file, ...command.args] };
}

export async function cpuTimeAvailable(): Promise<boolean> {
  return access(TIME, constants.X_OK).then(() => true, () => false);
}

export async function readCpuTime(report: string): Promise<number | undefined> {
  try {
    const file = await open(report, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const buffer = Buffer.alloc(257);
      const { bytesRead } = await file.read(buffer);
      if (bytesRead >= buffer.length) return undefined;
      const match = REPORT.exec(buffer.toString("utf8", 0, bytesRead));
      if (match === null) return undefined;
      const us = Math.round((Number(match[1]) + Number(match[2])) * 1_000_000);
      return Number.isSafeInteger(us) ? us : undefined;
    } finally {
      await file.close();
    }
  } catch {
    return undefined;
  }
}
