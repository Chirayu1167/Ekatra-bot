import { createFileRoute } from "@tanstack/react-router";
import { ChatHistoryScreen } from "@/components/console/chat-history-screen";

export const Route = createFileRoute("/chat-history")({ component: ChatHistoryScreen });
