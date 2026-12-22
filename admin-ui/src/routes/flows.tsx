import { createFileRoute } from "@tanstack/react-router";
import { FlowsScreen } from "@/components/console/studio-screens";

export const Route = createFileRoute("/flows")({ component: FlowsScreen });
