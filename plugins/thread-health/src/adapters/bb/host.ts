import { experimental_defineHostEntry } from "@get-bb/plugin-sdk";
import { hostContract } from "./host-contract.ts";

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {},
});
