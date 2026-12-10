import { useCallback, useEffect, useRef, useState } from "react";
import type { WebhookEvent } from "../../shared/types";
import { formatBytes } from "../utils/format";
import { playNotificationChime } from "../utils/sound";

export function useNotifications(onSelectEvent: (id: string) => void) {
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const [notificationPermission, setNotificationPermission] = useState<
    NotificationPermission | "unsupported"
  >(() =>
    typeof window !== "undefined" && "Notification" in window
      ? Notification.permission
      : "unsupported"
  );
  const [soundEnabled, setSoundEnabled] = useState(false);

  const notificationsRef = useRef(notificationsEnabled);
  const soundRef = useRef(soundEnabled);
  const onSelectRef = useRef(onSelectEvent);

  useEffect(() => {
    notificationsRef.current = notificationsEnabled;
    soundRef.current = soundEnabled;
    onSelectRef.current = onSelectEvent;
  }, [notificationsEnabled, soundEnabled, onSelectEvent]);

  const toggleNotifications = useCallback(async () => {
    if (notificationPermission === "unsupported") return;

    if (notificationsEnabled) {
      setNotificationsEnabled(false);
      return;
    }

    if (Notification.permission === "granted") {
      setNotificationsEnabled(true);
      setNotificationPermission("granted");
      return;
    }

    if (Notification.permission === "denied") {
      setNotificationPermission("denied");
      return;
    }

    const perm = await Notification.requestPermission();
    setNotificationPermission(perm);
    if (perm === "granted") {
      setNotificationsEnabled(true);
    }
  }, [notificationPermission, notificationsEnabled]);

  const toggleSound = useCallback(() => {
    setSoundEnabled((prev) => {
      const next = !prev;
      if (next) playNotificationChime(false);
      return next;
    });
  }, []);

  const lastNotifyAtRef = useRef(0);

  const notifyWebhook = useCallback((event: WebhookEvent) => {
    if (soundRef.current) {
      playNotificationChime(event.authStatus === "unauthorized");
    }

    if (
      notificationsRef.current &&
      "Notification" in window &&
      Notification.permission === "granted"
    ) {
      // Throttle OS notifications during traffic bursts: at most one every
      // 1.5s, reusing a fixed tag so rapid events replace a single entry
      // instead of spamming hundreds of stacked system notifications.
      const now = Date.now();
      if (now - lastNotifyAtRef.current < 1500) return;
      lastNotifyAtRef.current = now;

      const bodyPreview = event.body
        ? event.body.replace(/\s+/g, " ").slice(0, 110)
        : `Status ${event.responseSent.statusCode} • ${formatBytes(event.bodySize)}`;
      const title = `${event.method} ${event.path} (${event.responseSent.statusCode})`;
      const notif = new Notification(title, {
        body: bodyPreview,
        tag: "zerohook-webhook",
      });
      notif.onclick = () => {
        window.focus();
        onSelectRef.current(event.id);
        notif.close();
      };
    }
  }, []);

  return {
    notificationsEnabled,
    notificationPermission,
    soundEnabled,
    toggleNotifications,
    toggleSound,
    notifyWebhook,
  };
}
