import { createRoot } from "react-dom/client";
import { EmploymentDocuments } from "../../src/ui/work/employment-documents/index.tsx";
import "../../src/ui/work/work.css";

async function call(method, input, signal) {
  const response = await fetch("/rpc", {
    method: "POST", body: JSON.stringify({ method, input }), signal,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message);
  return result;
}

createRoot(document.querySelector("#root")).render(
  <main className="ledger-work">
    <EmploymentDocuments clientId="client" contracts={[{ id: "employment", reference: "T-1" }]} call={call} />
  </main>,
);
