import { listMyNotifications } from "@/lib/notifications/service";
import { NotificationBell } from "./notification-bell";

/** Server component: loads the signed-in user's own notifications for the topbar bell. */
export async function NotificationsSlot({ userId }: { userId: string }) {
  let data: Awaited<ReturnType<typeof listMyNotifications>>;
  try {
    data = await listMyNotifications(userId, 15);
  } catch {
    return null; // the bell is non-essential; never break page rendering over it
  }
  return <NotificationBell items={data.items} unread={data.unread} />;
}
