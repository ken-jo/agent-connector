import { main } from "./standalone.js";

process.exitCode = await main(["mcp", ...process.argv.slice(2)]);
