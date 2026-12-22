import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, MessageCircle, Search, Send } from "lucide-react";
import { adminApi, type ChatSummary } from "@/api/admin";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { ConsoleShell } from "./console-shell";
import { EmptyState, ErrorState, LoadingState, StatusBadge } from "./shared";

/**
 * Chat History. Same layout as the MicroLearn console: the list of conversations on the left and
 * the selected conversation loading in a panel on the right (no popup). On a narrow screen the
 * panel takes over the page with a Back button.
 */

const errorText = (error: unknown) => (error instanceof Error ? error.message : "The request failed. Please try again.");

const initials = (chat: ChatSummary) => (chat.name || "?").trim().slice(0, 1).toUpperCase();

function formatWhen(iso: string): string {
  const date = new Date(iso);
  const now = new Date();
  return date.toDateString() === now.toDateString()
    ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString([], { day: "numeric", month: "short" });
}

function ChatRow({ chat, active, onSelect }: { chat: ChatSummary; active: boolean; onSelect: () => void }) {
  return (
    <button
      className={cn("flex w-full items-start gap-3 border-b p-3 text-left transition-colors hover:bg-muted/50", active && "bg-primary/10")}
      onClick={onSelect}
      type="button"
    >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-semibold text-primary">{initials(chat)}</span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-semibold">{chat.name || "Unnamed learner"}</span>
          {chat.lastMessage && <span className="shrink-0 text-xs text-muted-foreground">{formatWhen(chat.lastMessage.at)}</span>}
        </span>
        <span className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>{chat.phone}</span>
          <span className="rounded bg-muted px-1.5 py-0.5 capitalize">{chat.platform}</span>
          {chat.needsAttention && <span className="rounded-full bg-red-50 px-1.5 py-0.5 font-semibold text-red-700 dark:bg-red-500/10 dark:text-red-400">Needs attention</span>}
        </span>
        <span className="mt-0.5 block truncate text-sm text-muted-foreground">
          {chat.lastMessage ? `${chat.lastMessage.direction === "out" ? "You: " : ""}${chat.lastMessage.text || "(media)"}` : "No messages"}
        </span>
      </span>
    </button>
  );
}

function ConversationPanel({ chatId, onBack }: { chatId: number; onBack: () => void }) {
  const client = useQueryClient();
  const [text, setText] = React.useState("");
  const [error, setError] = React.useState("");
  const bottom = React.useRef<HTMLDivElement | null>(null);
  const convo = useQuery({ queryKey: ["chat", chatId], queryFn: () => adminApi.chats.get(chatId), refetchInterval: 8000 });
  const refresh = async () => {
    await Promise.all([client.invalidateQueries({ queryKey: ["chat", chatId] }), client.invalidateQueries({ queryKey: ["chats"] })]);
  };
  const send = useMutation({
    mutationFn: () => adminApi.chats.reply(chatId, text.trim()),
    onSuccess: async () => { setText(""); setError(""); await refresh(); },
    onError: (cause) => setError(errorText(cause)),
  });
  const resolve = useMutation({
    mutationFn: () => adminApi.chats.resolve(chatId),
    onSuccess: async () => { setError(""); await refresh(); },
    onError: (cause) => setError(errorText(cause)),
  });
  React.useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [convo.data?.messages.length, chatId]);

  if (convo.isLoading) return <LoadingState>Loading conversation…</LoadingState>;
  if (convo.isError || !convo.data) return <ErrorState message={errorText(convo.error)} />;
  const { chat, messages, handoffId } = convo.data;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-3 border-b p-4">
        <Button aria-label="Back to chats" className="lg:hidden" onClick={onBack} size="sm" type="button" variant="ghost"><ArrowLeft size={18} /></Button>
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-semibold text-primary">{initials(chat)}</span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-semibold">{chat.name || "Unnamed learner"}</h2>
          <p className="text-xs text-muted-foreground">{chat.phone} · <span className="capitalize">{chat.platform}</span></p>
        </div>
        {handoffId !== null && <StatusBadge status="open" />}
        {handoffId !== null && <Button disabled={resolve.isPending} onClick={() => resolve.mutate()} size="sm" type="button" variant="outline">Mark resolved</Button>}
      </div>

      <div aria-label="Messages" className="min-h-0 flex-1 space-y-2 overflow-y-auto bg-muted/30 p-4" role="log">
        {messages.length === 0 ? <EmptyState>No messages yet.</EmptyState> : messages.map((message, index) => (
          <div className={cn("flex", message.direction === "out" ? "justify-end" : "justify-start")} key={`${message.at}-${index}`}>
            <div className={cn("max-w-[85%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm shadow-sm", message.direction === "out" ? "bg-primary text-primary-foreground" : "border bg-card")}>
              {message.text || "(media)"}
              <span className="mt-1 block text-[10px] opacity-70">{new Date(message.at).toLocaleString()}{message.direction === "out" ? ` · ${message.status}` : ""}</span>
            </div>
          </div>
        ))}
        <div ref={bottom} />
      </div>

      <form className="space-y-2 border-t p-3" onSubmit={(event) => { event.preventDefault(); if (text.trim()) send.mutate(); }}>
        {error && <ErrorState message={error} />}
        {!chat.windowOpen && chat.platform === "whatsapp" && (
          <p className="text-xs text-muted-foreground">WhatsApp only allows free replies within 24 hours of the learner’s last message. That window has closed; an approved template is needed to message them now.</p>
        )}
        <div className="flex items-end gap-2">
          <textarea
            aria-label="Reply"
            className="min-h-10 flex-1 resize-none rounded-md border bg-background p-2 text-sm"
            disabled={!chat.windowOpen && chat.platform === "whatsapp"}
            maxLength={1000}
            onChange={(event) => setText(event.target.value)}
            placeholder="Write a reply"
            rows={2}
            value={text}
          />
          <Button aria-label="Send reply" disabled={!text.trim() || send.isPending || (!chat.windowOpen && chat.platform === "whatsapp")} type="submit"><Send size={16} /></Button>
        </div>
      </form>
    </div>
  );
}

export function ChatHistoryScreen() {
  const [search, setSearch] = React.useState("");
  const [filter, setFilter] = React.useState<"all" | "attention">("all");
  const [platform, setPlatform] = React.useState<"" | "whatsapp" | "telegram">("");
  const [selectedId, setSelectedId] = React.useState<number | null>(null);
  const [debounced, setDebounced] = React.useState("");
  React.useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);
  const list = useQuery({
    queryKey: ["chats", debounced, filter, platform],
    queryFn: () => adminApi.chats.list({ ...(debounced ? { search: debounced } : {}), filter, ...(platform ? { platform } : {}) }),
    refetchInterval: 15000,
  });
  return (
    <ConsoleShell description="Review learner conversations and reply from here." title="Chat History">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)]">
        <section aria-label="Conversations" className={cn("flex flex-col overflow-hidden rounded-lg border bg-card lg:h-[calc(100vh-11rem)]", selectedId !== null && "hidden lg:flex")}>
          <div className="space-y-3 border-b p-3">
            <div className="relative">
              <Search className="absolute left-3 top-3 text-muted-foreground" size={16} />
              <Input aria-label="Search chats" className="pl-9" onChange={(event) => setSearch(event.target.value)} placeholder="Search name or phone" value={search} />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={() => setFilter("all")} size="sm" type="button" variant={filter === "all" ? "default" : "outline"}>All</Button>
              <Button onClick={() => setFilter("attention")} size="sm" type="button" variant={filter === "attention" ? "default" : "outline"}>Needs attention</Button>
              <select aria-label="Platform" className="ml-auto h-9 rounded-md border bg-background px-2 text-sm" onChange={(event) => setPlatform(event.target.value as typeof platform)} value={platform}>
                <option value="">All platforms</option><option value="whatsapp">WhatsApp</option><option value="telegram">Telegram</option>
              </select>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {list.isLoading ? <LoadingState>Loading chats…</LoadingState>
              : list.isError ? <div className="p-3"><ErrorState message={errorText(list.error)} /></div>
                : !list.data?.chats.length ? <div className="p-3"><EmptyState>{filter === "attention" ? "No one is waiting for a reply." : "No conversations yet."}</EmptyState></div>
                  : list.data.chats.map((chat) => <ChatRow active={chat.id === selectedId} chat={chat} key={chat.id} onSelect={() => setSelectedId(chat.id)} />)}
          </div>
        </section>

        <section aria-label="Conversation" className={cn("overflow-hidden rounded-lg border bg-card lg:h-[calc(100vh-11rem)]", selectedId === null && "hidden lg:block", selectedId !== null && "h-[calc(100vh-11rem)]")}>
          {selectedId === null ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center text-muted-foreground">
              <MessageCircle size={32} />
              <p className="text-sm">Select a conversation to read it here.</p>
            </div>
          ) : (
            <ConversationPanel chatId={selectedId} key={selectedId} onBack={() => setSelectedId(null)} />
          )}
        </section>
      </div>
    </ConsoleShell>
  );
}
