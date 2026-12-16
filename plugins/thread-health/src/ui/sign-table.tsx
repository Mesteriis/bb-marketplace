import type { Sign } from "../core/types.ts";
import { formatSignValue, formatThreshold, severityLabel, signName } from "./format.ts";
import { STATE_TEXT, TABLE, TD, TH } from "./styles.ts";

/** The four signs with state, value and threshold. */
export function SignTable({ signs, id }: { signs: readonly Sign[]; id?: string }) {
  return (
    <table id={id} aria-label="Признаки" className={TABLE}>
      <thead>
        <tr>
          <th scope="col" className={TH}>Признак</th>
          <th scope="col" className={TH}>Состояние</th>
          <th scope="col" className={TH}>Значение</th>
          <th scope="col" className={TH}>Порог</th>
        </tr>
      </thead>
      <tbody>
        {signs.map((sign) => (
          <tr key={sign.id}>
            <td className={TD}>{signName(sign.id)}</td>
            <td className={`${TD} ${STATE_TEXT[sign.severity]}`}>{severityLabel(sign.severity)}</td>
            <td className={TD}>{formatSignValue(sign)}</td>
            <td className={TD}>{formatThreshold(sign)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
