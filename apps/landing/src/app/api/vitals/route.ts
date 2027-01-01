import { SITE_URL } from "@/content/site";
import { receiveWebVitals } from "@/telemetry/web-vitals";

// Web vitals from the site's pages (WebVitalsReporter), recorded as OpenTelemetry metrics.
export async function POST(request: Request) {
  return receiveWebVitals(request, SITE_URL);
}
