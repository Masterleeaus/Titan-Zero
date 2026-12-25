/** Every internal API v1 route (#1407). Add a resource here; the OpenAPI document follows. */
import type { V1Route } from './kernel.ts';
import { customerRoutes } from './resources/customers.ts';
import { serviceRoutes } from './resources/services.ts';
import { invoiceRoutes } from './resources/invoices.ts';
import { smartTaskRoutes } from './resources/smart-tasks.ts';
import { jobRoutes } from './resources/jobs.ts';
import { bookingRoutes } from './resources/bookings.ts';
import { staffRoutes } from './resources/staff.ts';
import { bookingWriteRoutes } from './resources/booking-writes.ts';

// The v1 quote resource remains held; canonical desk quote routes are unaffected.
export const V1_ROUTES: readonly V1Route[] = Object.freeze([...serviceRoutes, ...customerRoutes, ...smartTaskRoutes, ...invoiceRoutes, ...jobRoutes, ...bookingRoutes, ...bookingWriteRoutes, ...staffRoutes]);
