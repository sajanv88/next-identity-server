import type { Route } from "next";

export const CLIENTS_LIST_PATH = "/admin/clients";

/** A client's admin page, by its row id: its client id can be a URL. */
export function clientPath(id: string): Route {
  return `${CLIENTS_LIST_PATH}/${id}` as Route;
}

/** A page of the people with access to it; page 1 is the page's own address. */
export function clientHref(id: string, page = 1): Route {
  return (page > 1 ? `${clientPath(id)}?page=${page}` : clientPath(id)) as Route;
}
