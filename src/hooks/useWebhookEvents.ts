import { useCallback, useMemo, useState } from "react";
import type { WebhookEvent } from "../../shared/types";

const MAX_IN_MEMORY_EVENTS = 500;

export function useWebhookEvents() {
  const [events, setEvents] = useState<WebhookEvent[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [unreadIds, setUnreadIds] = useState<Set<string>>(() => new Set());
  const [searchQuery, setSearchQuery] = useState("");
  const [methodFilter, setMethodFilter] = useState<string>("ALL");

  const addEvent = useCallback((event: WebhookEvent) => {
    setEvents((prev) => [event, ...prev].slice(0, MAX_IN_MEMORY_EVENTS));
    setUnreadIds((prev) => {
      const next = new Set(prev);
      next.add(event.id);
      return next;
    });
    setSelectedId((curr) =>
      event.headers["x-zerohook-test"] === "true"
        ? event.id
        : (curr ?? event.id)
    );
  }, []);

  const selectEvent = useCallback((id: string) => {
    setSelectedId(id);
    setUnreadIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const clearEvents = useCallback(() => {
    setEvents([]);
    setSelectedId(null);
    setUnreadIds(new Set());
  }, []);

  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return events.filter((ev) => {
      if (methodFilter !== "ALL" && ev.method !== methodFilter) return false;
      if (!q) return true;
      if (ev.path.toLowerCase().includes(q)) return true;
      if (ev.method.toLowerCase().includes(q)) return true;
      if (ev.body.toLowerCase().includes(q)) return true;
      if (
        Object.entries(ev.headers).some(
          ([k, v]) =>
            k.toLowerCase().includes(q) || v.toLowerCase().includes(q)
        )
      ) {
        return true;
      }
      if (
        Object.entries(ev.query).some(
          ([k, v]) =>
            k.toLowerCase().includes(q) || v.toLowerCase().includes(q)
        )
      ) {
        return true;
      }
      return false;
    });
  }, [events, searchQuery, methodFilter]);

  const selectedEvent = useMemo(
    () => events.find((e) => e.id === selectedId) ?? null,
    [events, selectedId]
  );

  return {
    events,
    filteredEvents,
    selectedId,
    selectedEvent,
    unreadIds,
    searchQuery,
    setSearchQuery,
    methodFilter,
    setMethodFilter,
    addEvent,
    selectEvent,
    clearEvents,
  };
}
