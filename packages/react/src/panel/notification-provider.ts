'use client';

import type { NotificationProvider } from '@refinedev/core';
import { toast } from 'sonner';

/**
 * Refine notifications → sonner. `FilaPanel` does not mount a `<Toaster>`: the host mounts exactly
 * one (spike S3 §5), and `toast()` renders there because `sonner` is a peer dependency.
 */
export const sonnerNotificationProvider: NotificationProvider = {
  open: ({ key, type, message, description, cancelMutation, undoableTimeout }) => {
    const options = { id: key, description };
    if (type === 'success') toast.success(message, options);
    else if (type === 'error') toast.error(message, options);
    else {
      toast(message, {
        ...options,
        ...(undoableTimeout ? { duration: undoableTimeout * 1000 } : {}),
        ...(cancelMutation ? { action: { label: 'Undo', onClick: cancelMutation } } : {}),
      });
    }
  },
  close: (key) => {
    toast.dismiss(key);
  },
};
