import { createFileRoute } from "@tanstack/react-router";
import { CohortsScreen } from "@/components/console/microlearn-screens";

export const Route = createFileRoute("/cohorts")({ component: CohortsScreen });
