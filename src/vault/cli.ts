import { main } from "./standalone.js";

process.exitCode = await main(process.argv.slice(2));
