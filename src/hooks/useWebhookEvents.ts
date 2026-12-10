import { useCallback, useMemo, useReducer, useState } from "react";
import type { WebhookEvent } from "../../shared/types";

const MAX_IN_MEMORY_EVENTS = 500;
const MAX_IN_MEMORY_BYTES = 20 * 1024 * 1024; // 20 MB total body cap in browser RAM

interface EventsState {
  events: WebhookEvent[];
  selectedId: string | null;
  unreadIds: Set<string>;
}

type EventsAction =
  | { type: "add"; event: WebhookEvent }
  | { type: "select"; id: string }
  | { type: "clear" };

function estimateEventBytes(ev: WebhookEvent): number {
  return ev.body.length + 512;
}

function eventsReducer(state: EventsState, action: EventsAction): EventsState {
  if (action.type === "clear") {
    return {
      events: [],
      selectedId: null,
      unreadIds: new Set(),
    };
  }

  if (action.type === "select") {
    if (state.selectedId === action.id && !state.unreadIds.has(action.id)) {
      return state;
    }
    const nextUnread = new Set(state.unreadIds);
    nextUnread.delete(action.id);
    return {
      ...state,
      selectedId: action.id,
      unreadIds: nextUnread,
    };
  }

  // Add event while enforcing both count cap (500) and byte cap (20 MB),
  // pruning evicted IDs from unreadIds and keeping selectedId valid.
  const combined = [action.event, ...state.events];
  const kept: WebhookEvent[] = [];
  let totalBytes = 0;

  for (const ev of combined) {
    if (kept.length >= MAX_IN_MEMORY_EVENTS) break;
    const evBytes = estimateEventBytes(ev);
    if (kept.length > 0 && totalBytes + evBytes > MAX_IN_MEMORY_BYTES) break;
    kept.push(ev);
    totalBytes += evBytes;
  }

  const keptIds = new Set(kept.map((e) => e.id));
  const nextUnread = new Set<string>();
  for (const id of state.unreadIds) {
    if (keptIds.has(id)) nextUnread.add(id);
  }
  nextUnread.add(action.event.id);

  let nextSelectedId: string | null;
  if (action.event.headers["x-zerohook-test"] === "true") {
    nextSelectedId = action.event.id;
  } else if (state.selectedId && keptIds.has(state.selectedId)) {
    nextSelectedId = state.selectedId;
  } else {
    nextSelectedId = kept[0]?.id ?? null;
  }

  return {
    events: kept,
    selectedId: nextSelectedId,
    unreadIds: nextUnread,
  };
}

const INITIAL_STATE: EventsState = {
  events: [],
  selectedId: null,
  unreadIds: new Set(),
};

export function useWebhookEvents() {
  const [state, dispatch] = useReducer(eventsReducer, INITIAL_STATE);
  const [searchQuery, setSearchQuery] = useState("");
  const [methodFilter, setMethodFilter] = useState<string>("ALL");

  const addEvent = useCallback((event: WebhookEvent) => {
    dispatch({ type: "add", event });
  }, []);

  const selectEvent = useCallback((id: string) => {
    dispatch({ type: "select", id });
  }, []);

  const clearEvents = useCallback(() => {
    dispatch({ type: "clear" });
  }, []);

  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return state.events.filter((ev) => {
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
  }, [state.events, searchQuery, methodFilter]);

  const selectedEvent = useMemo(
    () => state.events.find((e) => e.id === state.selectedId) ?? null,
    [state.events, state.selectedId]
  );

  return {
    events: state.events,
    filteredEvents,
    selectedId: state.selectedId,
    selectedEvent,
    unreadIds: state.unreadIds,
    searchQuery,
    setSearchQuery,
    methodFilter,
    setMethodFilter,
    addEvent,
    selectEvent,
    clearEvents,
  };
}
