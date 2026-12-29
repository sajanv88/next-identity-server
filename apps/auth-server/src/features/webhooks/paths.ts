import type { Route } from "next";
import { WEBHOOKS_PAGE } from "@/shared/webhooks/events";

export const WEBHOOKS_PATH = WEBHOOKS_PAGE satisfies Route;

export const webhookPath = (id: string) => `${WEBHOOKS_PATH}/${id}` as Route;

export const webhookHref = (id: string, page: number) =>
  (page > 1 ? `${webhookPath(id)}?page=${page}` : webhookPath(id)) as Route;
