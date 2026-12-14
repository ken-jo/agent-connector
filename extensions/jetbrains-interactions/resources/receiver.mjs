// Embedded in the plugin. Narrow stdio protocol: never relay text from the IDE.
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const lines = createInterface({ input: process.stdin });
let pending;
let receiver;
let closed = false;
let next = 0;
function stop() {
  closed = true;
  lines.close();
  receiver?.close();
  process.stdin.unref?.();
}
lines.once("close", () => { if (!closed) stop(); });
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
lines.on("line", line => {
  if (line === "stop") return stop();
  const reply = /^([1-9][0-9]*)\t(-1|[0-9]{1,2})$/.exec(line);
  if (reply && pending?.id === Number(reply[1])) pending.answer(Number(reply[2]));
});

const encode = text => Buffer.from(text, "utf8").toString("base64");
const driver = {
  choose(message, labels, signal, kind) {
    if (closed || signal.aborted || pending) return Promise.resolve(undefined);
    return new Promise(resolve => {
      const id = ++next;
      function answer(index) {
        signal.removeEventListener("abort", abort);
        pending = undefined;
        resolve(labels[index]);
      }
      function abort() {
        if (!closed) process.stdout.write("cancel\t" + id + "\n");
        answer(-1);
      }
      pending = { id, answer };
      signal.addEventListener("abort", abort, { once: true });
      process.stdout.write(["ask", id, kind, encode(message), ...labels.map(encode)].join("\t") + "\n");
    });
  },
};
try {
  const { listenForInteractions } = await import(pathToFileURL(process.argv[1]).href);
  receiver = await listenForInteractions("agent-manager", driver);
  if (closed) receiver.close();
  else process.stdout.write("ready\n");
} catch {
  process.exitCode = 1;
  stop();
}
