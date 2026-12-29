import { RowsSkeleton } from "@/shared/ui/list-skeleton/list-skeleton";

export default function Loading() {
  return <RowsSkeleton count={3} label="Loading the webhook" />;
}
