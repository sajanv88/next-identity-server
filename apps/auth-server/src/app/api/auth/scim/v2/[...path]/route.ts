import { toNextJsHandler } from "better-auth/next-js";
import { connection } from "next/server";
import { getAuth } from "@/shared/auth/auth";

// Directory sync (SCIM 2.0, shared/auth/scim.ts): identity providers change and deactivate
// people with PUT, PATCH and DELETE, which the catch-all /api/auth route doesn't serve. Only
// this path takes them; Better Auth checks each request's token and method itself.

export async function GET(request: Request): Promise<Response> {
  await connection();
  return toNextJsHandler(getAuth()).GET(request);
}

export async function POST(request: Request): Promise<Response> {
  await connection();
  return toNextJsHandler(getAuth()).POST(request);
}

export async function PUT(request: Request): Promise<Response> {
  await connection();
  return toNextJsHandler(getAuth()).PUT(request);
}

export async function PATCH(request: Request): Promise<Response> {
  await connection();
  return toNextJsHandler(getAuth()).PATCH(request);
}

export async function DELETE(request: Request): Promise<Response> {
  await connection();
  return toNextJsHandler(getAuth()).DELETE(request);
}
