import "server-only";
import { parseActivityQuery } from "../schemas/activity";
import { activityExportForAdmin } from "./activity";

/** GET /admin/activity/export. A 404 for anyone but an admin, through requireAdmin. */
export async function activityExport(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const file = await activityExportForAdmin(parseActivityQuery((name) => params.getAll(name)));
  const day = new Date().toISOString().slice(0, 10);
  return new Response(file.slice().buffer, {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="activity-${day}.xlsx"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
