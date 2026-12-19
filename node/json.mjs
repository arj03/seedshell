// The view's toJson and fromJson (assembly/view-lib/app.js), for node code that plays a view
// or an app: the keeper, the smoke test and the tests.
import { readFileSync } from "node:fs";

const lib = readFileSync(new URL("../assembly/view-lib/app.js", import.meta.url), "utf8");
export const { toJson, fromJson } = new Function("window", `${lib}\nreturn { toJson, fromJson };`)(
  { addEventListener() {} });
