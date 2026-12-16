import { createFileRoute } from "@tanstack/react-router";
import { AnalyticsScreen } from "@/components/console/microlearn-screens";

export const Route = createFileRoute("/analytics")({ component: AnalyticsScreen });
