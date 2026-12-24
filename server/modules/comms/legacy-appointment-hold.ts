// #1351: the retired flow calendar has no authority to create or mutate a booking.
// No environment switch: enable a replacement only after the canonical path is certified.
export const LEGACY_APPOINTMENT_HELD_CODE = 'LEGACY_APPOINTMENT_WRITES_HELD';
export const LEGACY_APPOINTMENT_HELD_MESSAGE = 'Legacy appointment changes are unavailable. No booking was confirmed. Ask an authorized staff member to use native Bookings.';
export function legacyAppointmentWritesHeld(): boolean { return true; }
export function legacyAppointmentToolUnavailable() {
  return { success: false, code: LEGACY_APPOINTMENT_HELD_CODE, message: LEGACY_APPOINTMENT_HELD_MESSAGE };
}
