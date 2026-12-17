import type { AppModule } from '../module.types.js';
import { notificationsRouter } from './notifications.routes.js';

/** In-app notifications for the signed-in user. Send with `notify(userId, …)`. */
export const notificationsModule: AppModule = {
  name: 'notifications',
  router: notificationsRouter,
};

export { notify, type NotificationInput } from './notifications.service.js';
