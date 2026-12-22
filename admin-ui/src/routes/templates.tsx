import { createFileRoute } from "@tanstack/react-router";
import { TemplatesScreen } from "@/components/console/channels-screens";

export const Route = createFileRoute("/templates")({ component: TemplatesScreen });
