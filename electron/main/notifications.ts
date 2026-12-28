import * as fs from 'node:fs';
import * as path from 'node:path';
import type { BrowserWindow } from 'electron';
import { app, Notification } from 'electron';

// NOTE: keep this module at electron/main/ root — the `__dirname`-relative dev
// path below is calibrated to the compiled dist/electron/electron/main/ location;
// moving it into a subdirectory breaks resource resolution at runtime.
function getResourcePath(resource: string, isDev: boolean): string {
  if (isDev) {
    return path.join(__dirname, '../../../electron/resources', resource);
  } else {
    return path.join(app.getAppPath(), 'electron/resources', resource);
  }
}

function getIconPath(isDev: boolean): string | undefined {
  const iconPath = getResourcePath('icon.png', isDev);
  if (fs.existsSync(iconPath)) {
    return iconPath;
  }
  return undefined;
}

interface NotificationOptions {
  title: string;
  body: string;
  silent?: boolean;
  urgency?: 'normal' | 'critical' | 'low';
}

export function showNativeNotification(
  options: NotificationOptions,
  mainWindow: BrowserWindow | null,
  isDev: boolean
): void {
  const iconPath = getIconPath(isDev);

  const notification = new Notification({
    title: options.title,
    body: options.body,
    icon: iconPath,
    silent: options.silent ?? false,
    urgency: options.urgency ?? 'normal',
  });

  notification.on('click', () => {
    // Show and focus the main window when notification is clicked.
    // Guard against the window being destroyed between show() and click —
    // calling show()/focus() on a destroyed BrowserWindow throws.
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  notification.show();
}
