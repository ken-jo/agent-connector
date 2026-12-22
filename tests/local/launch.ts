import { randomBytes } from "node:crypto";

/** Redeem a private link the way local.js does. */
export async function openSession(url: string, page = randomBytes(32).toString("hex")) {
  const { origin, hash } = new URL(url);
  const response = await fetch(origin + "/api/launch", {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ code: new URLSearchParams(hash.slice(1)).get("launch"), page }),
  });
  const data = await response.json() as { token?: string; error?: string };
  return { origin, status: response.status, ...data };
}
