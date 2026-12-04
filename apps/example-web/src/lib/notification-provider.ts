import type { NotificationProvider } from '@refinedev/core';
import { toast } from 'sonner';

/**
 * Refine notifications → sonner. The single `<Toaster>` is mounted by the host (app/providers.tsx);
 * this only calls `toast()`, which shares that instance.
 */
export const notificationProvider: NotificationProvider = {
  open: ({ key, type, message, description }) => {
    const options = { id: key, description };
    if (type === 'success') toast.success(message, options);
    else if (type === 'error') toast.error(message, options);
    else toast(message, options);
  },
  close: (key) => {
    toast.dismiss(key);
  },
};
