/** Every internal API v1 route (#1407). Add a resource here; the OpenAPI document follows. */
import type { V1Route } from './kernel.ts';
import { customerRoutes } from './resources/customers.ts';
import { quoteRoutes } from './resources/quotes.ts';
import { serviceRoutes } from './resources/services.ts';
import { invoiceRoutes } from './resources/invoices.ts';
import { smartTaskRoutes } from './resources/smart-tasks.ts';
import { jobRoutes } from './resources/jobs.ts';
import { bookingRoutes } from './resources/bookings.ts';
import { bookingWriteRoutes } from './resources/booking-writes.ts';

export const V1_ROUTES: readonly V1Route[] = Object.freeze([...serviceRoutes, ...customerRoutes, ...quoteRoutes, ...smartTaskRoutes, ...invoiceRoutes, ...jobRoutes, ...bookingRoutes, ...bookingWriteRoutes]);
