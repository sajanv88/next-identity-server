import { connection } from "next/server";

// Liveness and readiness for Docker's HEALTHCHECK and the Kubernetes probes.
export async function GET() {
  await connection();
  return Response.json({ status: "ok" }, { headers: { "Cache-Control": "no-store" } });
}
