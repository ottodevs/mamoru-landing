/** Prints the newest weekly update as it is posted to DeltaV, with its length: `bun scripts/update-text.ts [number]`. */
import { UPDATES, updateText } from "../src/updates";

const wanted = process.argv[2] ? Number(process.argv[2]) : UPDATES[0]?.number;
const update = UPDATES.find((u) => u.number === wanted);
if (!update) throw new Error(`no update ${wanted}`);
const text = updateText(update);
console.log(text);
console.error(`\n${text.length} characters`);
