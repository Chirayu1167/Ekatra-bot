import { createFileRoute } from "@tanstack/react-router";
import { PaymentsScreen } from "@/components/console/channels-screens";

export const Route = createFileRoute("/payments")({ component: PaymentsScreen });
