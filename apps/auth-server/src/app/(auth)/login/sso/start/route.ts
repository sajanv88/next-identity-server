import { connection, type NextRequest } from "next/server";
import { startCompanySignIn } from "@/features/sso-sign-in";

export async function GET(request: NextRequest) {
  await connection();
  return startCompanySignIn(request.nextUrl.searchParams);
}
