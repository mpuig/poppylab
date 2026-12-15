import { argv } from "node:process";
import { log } from "node:console";
import { runtimeReplay } from "./intelligence.mjs";

if (argv.length !== 2) throw Error("Usage: pnpm -s bench:task-context");
log(JSON.stringify(runtimeReplay("task-context"), null, 2));
