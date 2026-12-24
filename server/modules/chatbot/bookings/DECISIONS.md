# Chatbot bookings slice: decisions

Source: `Commerce-Crew-main/extensions/chatbot-booking/` (BookingRuntime, Appointment model, WebhookDispatcher,
ExtensionHealthService, FeatureFlags) and the booking-assistant parts of `extensions/chatbot/`.
Test file: `tests/modules/chatbot-bookings.test.mjs` (38 tests, all passing).

Items marked **REVIEW** need the owner's decision before this is merged.

## Existing Desk code checked first

- `server/modules/booking-agent/`: a port of PhoneCallAgent's booking tools. It is provider-based (Cal.com or Calendly
  style), has an approvals gate, and uses zod schemas and in-memory adapters that are keyed by companyId. Not reused: it
  models a remote calendar, not local calendars with working hours. Its patterns (company-first maps, strict input
  objects, E.164 regex, email check, ISO 8601 with an offset for times) were the reference for this slice.
- `shared/schema.ts` `appointments` and `appointment_settings`: user-scoped (`user_id` not null), `company_id` nullable,
  no overlap guard. Not reused. The new `chatbot_*` tables are separate. **REVIEW:** confirm the owner does not want the
  chatbot bookings to land in the existing `appointments` table instead.
- `server/services/appointment-elevenlabs-tool.ts` and `google-calendar.service.ts`: the voice-call appointment flow. Not reused.
- `tests/security/appointment-secret-fail-closed.test.mjs`: covers the ElevenLabs appointment webhook secret. Not reused.
  The same principle is applied: the webhook signing secret is required and an empty secret is refused.
- Reused directly: `requireCompanyId` and `ChatbotError` from `chatbot-scope.ts`; the exact-match env flag pattern
  (`=== "1"`) from `server/integrations/titan-field/local-link-route.ts`.
- Not imported: `booking-agent/schemas.ts` exports `isIanaTimezone`, but it imports `zod`, which is not installed in
  this checkout. Importing it breaks the test run. `isValidTimezone` is a local copy with the same behaviour. Swap it
  when zod is present (see `availability.ts`).

## Feature flag

- D1. `CHATBOT_BOOKINGS_ENABLED`, default OFF. Only the exact value `"1"` enables it. Read by `isBookingsEnabled(env)`.
- D2. With the flag off, every booking service method throws 503. The booking-assistant instruction returns `null`.
  The tag is never stripped or reported.
- D3. The service takes `enabled` as a dependency. The default reads the environment. Tests pass it explicitly.

## Domain logic

- D4. **REVIEW: waitlisted rows do not block slots.** The PHP busy list excluded only `cancelled`, so waitlisted rows
  blocked time. A waitlist entry should not hold a slot. Promotion re-checks the slot, so nothing is double-booked.
- D5. Statuses are `confirmed`, `waitlisted`, `cancelled`, taken from the PHP writes. The default is `confirmed`.
- D6. State machine: confirmed to cancelled; waitlisted to confirmed or cancelled; cancelled is terminal. The PHP never
  checked transitions, so this is new. A transition that is not allowed returns 409.
- D7. No reschedule operation. The PHP runtime had none. `booking-agent` has a reschedule, but for a remote provider.
  Update (#630): the reschedule rules from Scheduled are in `reschedule-policy.ts` (confirmed only, future, at most
  366 days ahead, no conflict with itself). `service.reschedule()` uses them: body `local_start` (calendar
  timezone, keeps the length, refuses DST-gap and repeated times) or `starts_at` + `ends_at`. The new time must sit inside
  working hours. Storage moves the row only while it is still confirmed and still starts where the caller read it
  (compare-and-set), so two moves never both win. Event: `appointment.rescheduled`. The routes PATCH takes `startsAt` +
  `endsAt` together, without `status`.
- D8. **REVIEW: overlap rule.** Two intervals conflict when `a.start < b.end + buffer AND b.start < a.end + buffer`.
  This means a gap of at least `buffer_minutes` is required. The buffer is new (the PHP had none); the default is 0.
  The rule is chosen so the DB exclusion constraint can express it (see D16). UNVERIFIED against Postgres: the constraint is a draft and has not been run.
- D9. Double booking is prevented inside storage (UNVERIFIED against Postgres). `insertAppointment` and `transitionAppointment` check and write in one
  step. The PHP `book()` was a plain insert with no check, which allowed double booking. Ten concurrent bookings for one
  slot leave one confirmed row (tested).
- D10. **REVIEW: free slots come from working hours.** The PHP `available()` returned only busy rows and ignored
  `availability` and `timezone`. This port generates slots from `availability` in the calendar timezone, minus confirmed
  bookings (plus buffer), and never offers a past time.
- D11. **REVIEW: `availability` format.** The PHP column was untyped JSON. This port uses the same weekly shape as
  `appointment_settings.working_hours` (`{ monday: { enabled, start, end }, ... }`), mirrored locally, not imported.
  A null availability offers no slots (fail closed).
- D12. Slot length defaults to 30 minutes (range 5 to 480). The slot grid is anchored to the working-hours start, not to
  the query start or to now (an early version drifted off the hour; it is fixed and covered by a test).
- D13. **REVIEW: bookings must fall fully inside working hours.** The PHP accepted any time. Waitlist entries are held to
  the same rule.
- D14. Bookings must start in the future, and must be at least 5 minutes long and at most 480 minutes.
- D15. Range queries are at most 31 days (new limit). Metadata is at most 4 KB (new limit).
- D16. Storage carries a `blocked_range` column in the Drizzle draft. The migration should make it `tstzrange`, with
  `[starts_at, ends_at + buffer)`, and add an EXCLUDE constraint with `btree_gist`. This is written as a comment in
  `schema.DRAFT.ts` and must go in the migration SQL. No migration has been run. A draft is at `db/migrations-draft/0001_bookings_exclusion.sql`, not applied. UNVERIFIED against Postgres.
- D17. Availability responses return busy times only (start and end). Customer details are never returned. The PHP
  already selected only `starts_at` and `ends_at`.
- D18. **REVIEW: customer contact.** The PHP made name, email and phone nullable. This port requires a name and at least
  one of email or phone. Email must be a plain address. Phone must be E.164 (the booking-agent rule).
- D19. Unknown keys in any input are rejected with 422. This includes `companyId` and `status`. The PHP `$guarded = []`
  allowed mass assignment of any column.
- D20. Reminders: channel must be one of email, sms, whatsapp, telegram or web (the PHP accepted any string). Statuses are
  queued, sent, failed or cancelled (the PHP only ever wrote queued). `send_at` must be after now and before the
  appointment starts. A reminder cannot be added to a cancelled appointment.
- D21. Cancellation reason is optional and at most 500 characters.
- D22. DST: wall times in a DST gap (for example 02:30 on the spring-forward day) resolve to a neighbouring instant. This
  is documented in `zonedWallTimeToInstant`. It is not tested.

## Events, webhooks and health

- D23. `BookingEventSink` is a port with a no-op default. Events: `appointment.booked`, `appointment.waitlisted`,
  `appointment.status_changed`, `reminder.scheduled`.
- D24. Event payloads carry ids, status and times only. Customer name, email and phone are never sent (tested).
- D25. Signing: HMAC-SHA256 hex over the exact serialised body, sent in `X-Chatbot-Signature` (same header name as PHP).
  The PHP signed `json_encode($body)` and then let Laravel encode the body again, so the signed and sent bytes could differ.
  This port builds the body once and signs that string.
- D26. An empty secret throws. The PHP defaulted the secret to `''`, which made the HMAC forgeable.
- D27. Out of scope: the HTTP POST itself (`WebhookDispatcher::dispatch` used `Http::post`). The integration layer posts
  the body from `buildSignedBookingRequest`.
- D28. Health: the probe is injected. A failing probe reports `database: false`. The raw error message is not returned
  (the PHP returned it). The `configuration` check is passed in by the caller.

## Booking assistant

- D29. The five default conditions are copied verbatim as data. They are the owner-facing defaults.
- D30. The prompt text is written fresh for this port, not copied. The tag stays `[booking-assistant]` because the chatbot
  generators and the frontend depend on it.
- D31. Stored conditions are cleaned: whitespace collapsed, newlines removed, empties and non-strings dropped, duplicates
  removed, at most 20 items of 200 characters (new limits). If nothing usable remains, the defaults apply. This matches
  the PHP truthiness check on the array.
- D32. Only a trailing tag is removed, and only when the assistant is active. A tag in the middle of a reply is left alone.
- D33. The `booking_assistant_iframe` column is defined in `schema.DRAFT.ts`. The iframe rendering is UI and is out of scope.

## Storage and schema

- D34. `BookingStorage` is an interface with an in-memory implementation. Every method takes `companyId` first and calls
  `requireCompanyId` (403 on a missing or non-UUID value). The storage refuses to attach an appointment to a calendar in
  another company (tested).
- D35. No Drizzle implementation of `BookingStorage` is included. The contract is ready for one. Writing it needs a
  transaction and the EXCLUDE constraint in D16.
- D36. `schema.DRAFT.ts` defines `chatbot_booking_calendars`, `chatbot_appointments` and `chatbot_booking_reminders`, with
  composite FKs on `(company_id, id)`. `chatbot_appointments.conversation_id` references `chatbot_conversations` from
  `../schema.DRAFT.ts`. If that fragment changes, this import must change too.
- D37. The booking-assistant columns (`is_booking_assistant`, `booking_assistant_conditions`, `booking_assistant_iframe`)
  belong on `chatbots`. They are exported as `bookingAssistantChatbotColumns` for the chatbot slice to spread in. The
  chatbot fragment was not edited.
- D38. `blocked_range` was typed as `text` in the draft as a placeholder. Use `tstzrange` in the migration. It is now `tstzrange` in `db/bookings.ts` (UNVERIFIED against Postgres).

## Not ported

- Laravel plumbing: ServiceProvider, routes, controller `index` view, policies, `extension.json`, `upgrade.php`,
  uninstall (the PHP was a TODO that preserved data), translations and SCSS.
- Models and migrations are ported as TypeScript types and a Drizzle draft. No SQL migration is written.
- `ExtensionLogger`, `Metrics` (no logging or metrics infrastructure in this slice). `config/platform-quality.php` is
  replaced by the feature flag.
- The reminder worker (sending queued reminders), the WebhookDispatcher HTTP transport, and any WhatsApp, Telegram, Ably
  or payment transport. These are out of scope.
- `Http/Requests` and `Http/Resources` were empty folders in the source.

## Verification limits

- `tsc` was not run. This checkout has no `node_modules`, so there is no type check. The tests run with
  `--experimental-transform-types`, which strips types without checking them. Run a typecheck before merge.
- `zod` is not installed here, so `booking-agent` cannot be imported in this checkout.

## Drizzle (2026-11-08)

Files: `../db/bookings.ts` (tables), `drizzle-booking-storage.ts` (storage), `secret-box.ts` (encryption),
`../booking-routes/bookings-adapter.ts` (HTTP adapter). Test: `tests/modules/chatbot-bookings-drizzle.test.mjs`
(56 tests). Nothing is applied to a database. No migration was written; a draft is at `db/migrations-draft/0001_bookings_exclusion.sql` (UNVERIFIED against Postgres).

- DZ1. **Storage location.** `DrizzleBookingStorage` is in `drizzle-booking-storage.ts`, not in `booking-storage.ts`.
  The in-memory path and `index.ts` therefore do not load drizzle or `shared/schema.ts`. The `BookingStorage` interface
  is unchanged; the Drizzle version implements it, and adds the settings and numbering methods listed in DZ4 and DZ8.
- DZ2. **Tables** (in `../db/bookings.ts`): `chatbot_booking_calendars`, `chatbot_appointments`,
  `chatbot_booking_reminders`, `chatbot_booking_settings`. All carry `company_id`. Parent tables come from
  `shared/schema.ts`, which supersedes D36's import from the old draft. `shared/schema.ts` was not edited.
- DZ3. **Double booking, three layers.**
  (a) Drizzle partial unique index on `(company_id, calendar_id, starts_at) WHERE status = 'confirmed'` (UNVERIFIED against Postgres).
  (b) EXCLUDE constraint, written in the migration SQL only (UNVERIFIED against Postgres; draft in `db/migrations-draft/`). Drizzle 0.45 has no EXCLUDE builder. The SQL is in the
  header of `../db/bookings.ts`. `blocked_range` is now a real `tstzrange(starts_at, ends_at + buffer, '[)')`,
  replacing the text placeholder in D38.
  (c) The storage locks the calendar row (`SELECT ... FOR UPDATE`) inside a transaction, then runs the overlap check (UNVERIFIED against Postgres).
  SQLSTATE 23P01 and 23505 are mapped to `overlap` (409 at the service).
- DZ4. **Calendly token.** AES-256-GCM. Key: `CHATBOT_SECRET_KEY`, base64 for exactly 32 bytes. The key is read on
  first use. Missing, empty, wrong length or non-canonical base64 throws `SecretKeyError`. There is no plaintext
  fallback, and a save with no key throws before any query is built. Storage: three columns, `calendly_token_iv`
  (12 bytes), `calendly_token_tag` (16 bytes) and `calendly_token_ciphertext`, all base64. A CHECK keeps them
  all-or-nothing. Clearing the token (null) does not need the key.
- DZ5. **Key rotation.** No key-version column. Rotating the key means re-saving each token. Add a version column before
  the first real rotation. **REVIEW.**
- DZ6. **Token exposure.** `getSettings` returns only `hasCalendlyToken`. `readCalendlyToken` decrypts, for future
  provider calls. The HTTP adapter never calls it.
- DZ7. **Calendar numbers.** The HTTP contract uses numeric `calendarId`, and bookings use UUIDs. The table has a
  `calendar_number` serial, unique per company. The adapter maps between them. **REVIEW:** the simpler fix is to change
  the contract to UUID strings. That is a change to `booking-routes/contract.ts` and `router.ts`, which this pass did not
  touch.
- DZ8. **Adapter (`createBookingRoutesService`).** It builds the routes' `BookingService` from the slice service and
  storage. Used as the `service` option of `createBookingRouter`.
  - Customer name, email and phone come from metadata keys `customer_name`, `customer_email` and `customer_phone`. They
    are moved into their own columns and removed from metadata, and the bookings validator enforces the rules.
    **REVIEW:** the routes contract has no customer fields. Staff therefore cannot see who booked over HTTP. Add them to
    `BookingView` or a separate endpoint.
  - `status: "confirmed"` calls `book()`, and `status: "waitlisted"` calls `waitlist()`.
  - PATCH with a new start, end or metadata answers 422 (no reschedule in the slice; D7). PATCH `status: "confirmed"`
    calls `promote()`, and a 409 is returned if the slot is taken. PATCH `status: "waitlisted"` answers 409, since
    confirmed cannot move back.
  - Cancel and get return `null` for a missing or other-company id, as the contract requires.
  - List requires `from` and `to` (422 otherwise). The slice caps the range at 31 days. Without `calendar_id`, every
    calendar of the company is read. Status filter, sort and paging happen in memory. **REVIEW:** a server-side query
    would be better for large companies.
  - Settings return `calendlyAccessTokenSet` and the conditions list. The adapter maps fields explicitly, so an
    over-returning store cannot leak the token (tested with one).
- DZ9. **Router unchanged.** `router.ts`, `contract.ts`, `schemas.ts` and `DECISIONS.md` in `booking-routes/` are not
  edited in this pass. The booking-routes `DECISIONS.md` line about the Calendly token being plaintext is now out of date
  for the storage path (see DZ4). Update it when the routes are next touched.
- DZ10. **Flags.** The bookings flag (`CHATBOT_BOOKINGS_ENABLED=1`) still gates the service. The Drizzle storage does
  not read flags.
- DZ11. **Tests run with the integration hook.** `/home/claude/builder-test-deps/register.mjs` maps only express and
  zod, so `pg` and `drizzle-orm` do not resolve under it. The Drizzle test needs
  `/home/claude/integration-scratch/hook/register.mjs`. The existing bookings (38), booking-routes (23) and mount (4)
  tests still pass under the integration hook.
- DZ12. **Type check.** Narrow check only, on the four new files, in a scratch config outside the repo. Clean with
  `strict: false` and with `strict: true`. The three errors in `booking-service.ts` (`reason` on a union) come from the
  scratch config's `strict: false` and predate this pass. The file was not changed.
- DZ13. **Not done.** No migration is applied (a draft exists, see DZ3 (b)), no database run, no transaction tested against Postgres (the tests render SQL and
  check the buffer math, but do not execute). The EXCLUDE constraint is not checked. Run the migration against a
  scratch Postgres with `btree_gist` before merge.

## Rules from the Scheduled donor (#630)

Source: Masterleeaus/Scheduled `d0e1539` (MIT, Titan Zero), native engine and booking sidecar. Behaviour only, rewritten.
Map: `docs/AI_EXECUTION/SCHEDULED_MIGRATION_MAP.md` (PR #642).

- S1. `local-time.ts`: a customer's start is a local time in a place-based IANA zone. Offset names (`UTC+10`,
  `Etc/GMT-10`) are refused. A start in a DST gap or repeated at fall-back is refused with 422, never guessed.
  Working-hours windows keep the lenient `zonedWallTimeToInstant`.
- S2. `idempotency.ts`: keys are 8 to 100 of `A-Z a-z 0-9 . _ : -` (Scheduled native rule). The fingerprint is
  sha256 of canonical JSON over company, operation, actor and body. Same fingerprint replays the stored result;
  another fingerprint is 409. Storing the key needs a column, so wiring waits for the canonical booking table decision.
- S3. `reschedule-policy.ts`: see D7 update.

## Staff and prices (#630)

Open for review. Each was the best option I could see; say if any should change.

- SP1. **Price from the catalogue only.** A booking names `service_id` (business_services, 0046). The server sets
  `price_cents` and `currency` from that row. A price or currency in the request is an unknown field and refused.
- SP2. **Fixed price needs the service's length.** A fixed service must be booked for exactly `duration_minutes`.
  Hourly is `rate_cents` per hour times the booking length, rounded to the nearest cent (half up).
- SP3. **Inactive service:** 422. A service of another company or a missing one: 404, the same answer, so nothing leaks.
- SP4. **Service id is not stored on the booking.** 0052 has no column for it and the price is the snapshot. If the
  quote handoff (#668) needs the service later, a `service_id` column is a small follow-up migration.
- SP5. **Staff must be an active, undeleted member of the company**, checked by the service (422) and again by the
  0052 trigger for desk_app. The check runs the 0052 SECURITY DEFINER function; outside withTenant() the storage sets
  `app.company_id` for that one transaction, and never overrides one that is already set.
- SP6. **One person cannot be in two places.** A confirmed booking with staff is checked against that person's other
  confirmed bookings on every calendar of the company, using the new booking's calendar buffer. In Postgres the
  storage takes a transaction lock for the person after the calendar row lock (always calendar first, then staff), so
  two bookings for the same person on different calendars run one at a time. The database exclusion stays per calendar.
- SP7. **Moves and promotions keep the staff check.** A waitlisted booking promoted to confirmed, or a moved booking,
  is checked for the person too. A priced booking keeps its length when it moves (422 otherwise), so the stored price
  still matches. Changing length means cancel and book again.
- SP8. **The repeat-request fingerprint covers service and staff**, so the same key with another person is a 409.
- SP9. **Availability for one person.** `getAvailability` takes optional `staff_user_id` and `service_id`. With staff,
  that person's confirmed bookings on other calendars are busy too, widened by this calendar's buffer, and show in
  `busy` (times only). With a service, the slot length is the service's duration; a fixed service with a different
  `duration_minutes` is refused (422), an hourly one keeps the length asked for.
- SP10. **Holds not started.** The Scheduled map leaves "holds in MVP or deferred" to ChatGPT. The table exists in
  0052; the service waits for that call.

## Service link for the quote handoff (#630, #668)

- SL1. **The booking keeps its service and version (replaces SP4).** PR #668 asked for a canonical service id and an
  immutable price version on the booking, so the quote does not have to match on price. Migration 0053 adds
  `service_id` (composite key to `business_services (company_id, id)`, so only the same company's service) and
  `service_version` (the catalogue `version` when the booking was made). Both null or both set, and a booking with a
  service always has a price.
- SL2. **Separate migration, 0053.** The booking tables are now 0052, appended after the published 0051 (Zero's
  correction on #677), and the service link is 0053. #668's `0052_booking_quote_link` needs the next free number.
- SL3. **Fixed once set.** A trigger refuses any change to the service, version, price or currency of a booking that
  has a service, and refuses adding a service later. A different service or price is a new booking. Moves and
  cancels still work, because they keep these fields.
- SL4. **The version is not re-checked at insert.** The service reads the catalogue row and stores the version it
  priced with. A catalogue edit that lands in between gives the booking the older version, which is still the version
  that priced it.
- SL5. **Down refuses while any booking names a service** (55000), so the link is never silently lost.
- SL6. **Holds deferred for the first release (replaces SP10).** The Scheduled map defers holds unless the Scheduling & Enquiries Manager plugin's
  connected mode needs them. #477 asks only for the booking handoff, not a checkout hold, and the scheduling agent is
  parked. The 0052 table stays unused until someone needs it.
- SL7. **Test isolation.** `tenant-postgres-chatbot.test.mjs` reset its tables with `TRUNCATE ... CASCADE`, which also
  emptied the booking tables while the booking test file was running in parallel, and caused deadlocks. It now
  deletes its own tables, child tables first. Behaviour of the tests is the same.

## Staff hours and time off (#630, Scheduled map scenario 10)

- SH1. **Two new tables, migration 0055.** `chatbot_booking_staff_hours` holds one row per company and staff member: a
  timezone and the same weekly hours JSON a calendar uses. `chatbot_booking_staff_time_off` holds leave, days off and
  other blocked time (at most 366 days per entry, optional reason up to 500 characters). 0054 is left for #668's
  `0054_booking_quote_link`.
- SH2. **No hours row means the calendar's hours.** The map says "a missing hours row offers no slots". In Scheduled the
  hours row belongs to the location, and here the calendar plays that part: a calendar with no hours already offers
  nothing. A staff member with no hours of their own follows the calendar, so existing staff bookings keep working.
  Once a staff member has hours, a weekday that is missing or switched off offers no time with them (fails closed).
- SH3. **Both sets of hours apply.** A booking with a staff member must fit the calendar's hours and theirs. The error
  names which one failed ("outside working hours" or "outside that staff member's working hours"). Each set of hours
  is read in its own timezone. Overnight shifts are refused, as the map says for the first release.
- SH4. **Time off always blocks, with the calendar's buffer,** like a confirmed booking. It applies when offering
  times, booking, joining the waitlist, confirming from the waitlist and moving. Availability shows time off as busy,
  without the reason.
- SH5. **Hours are checked when a time is chosen (book, waitlist, move), not when a waitlisted booking is confirmed.**
  The calendar's hours are not re-checked on confirm either, so the two stay alike. Time off is checked on confirm.
- SH6. **No race between time off and a booking.** Adding time off takes the same per-staff lock as a booking, and the
  booking re-checks time off under that lock. Either the booking is refused, or it landed first and the new time off
  lists it in `overlappingBookings` for the owner to move. Existing bookings are never cancelled automatically.
- SH7. **Database limits.** Both tables use the 0052 row-level security. The app role can only write rows for active
  staff of its own company, and who a row belongs to never changes. Down refuses while either table holds rows (55000),
  so blocked time is never silently reopened.
- SH8. **Stale hours edits are refused.** Saving hours with an expected version that no longer matches (or with a
  version when none is stored) is a 409. Clearing the hours returns the staff member to the calendar's hours.
- SH9. **Service methods only.** `getStaffHours`, `setStaffHours`, `clearStaffHours`, `listTimeOff`, `addTimeOff` and
  `removeTimeOff` are on the booking service. The HTTP routes for the owner's settings screen come in a separate PR.

## Daily breaks (#630, Scheduled BreakWindow, 20 Dec 2026)

- BR1. **Breaks live in the weekly hours JSON.** Each day may carry `breaks: [{start, end}]` (HH:MM), at most 4. No
  migration: the staff hours and calendar `availability` columns are already JSON objects. Absent or empty means no
  breaks, and the stored day has no `breaks` key, so existing rows and clients are unchanged.
- BR2. **Calendars and staff hours both take breaks.** They share one validator. A calendar break applies to everyone
  booked on that calendar; a staff break narrows that person's hours further.
- BR3. **Checked on an enabled day only.** On an enabled day each break must sit inside the day's hours and no two may
  overlap. On a day that is off, breaks are kept as sent (sorted) and never used, so switching a day off and on again
  does not lose them.
- BR4. **A break splits the day's window.** `workingWindows` returns the pieces either side of each break. Slots start
  again at the end of the break, and a booking or a move that would start in, or run across, a break is refused with
  the existing "outside working hours" 422. Breaks take no buffer: the calendar buffer is between bookings only.
- BR5. **Times are local wall times.** Like the day's hours, a break is resolved in the hours' own timezone each day,
  so it stays at 12:00 across a daylight saving change.
- BR6. **The staff settings screen keeps breaks.** The client helper keeps breaks on load and save, so editing hours
  never drops one, and each day has Add break and Remove break.

## Minimum notice and owner calendar settings (#630, Scheduled min_notice, 20 Dec 2026)

- CN1. **Notice lives on the calendar.** Migration 0086 (numbered after 0080 to 0082, which #1265 has claimed) adds `min_notice_minutes` (0 to 43200, that is 30 days, default
  0) and `version` (default 1) to `chatbot_booking_calendars`. Existing calendars keep today's behaviour. The down
  file refuses while any calendar asks for notice, so a rollback cannot quietly allow short-notice bookings.
- CN2. **Notice applies to every new or moved start.** Free times never start sooner than now plus the notice, and
  book, waitlist and move refuse such a start with a 422 that says the notice in words ("at least 1 day notice").
  Owners who take same-day jobs set 0. Confirming a waitlisted booking does not recheck notice, matching SH5.
- CN3. **Owners edit a calendar as a whole set, with the version they read.** `PUT
  /api/desk/business/booking-calendars/:calendarNumber/settings` takes name, timezone, weekly hours, buffer and
  notice plus `expected_version`. A stale version gets 409 "Calendar settings changed, reload and try again", and the
  database update is a compare-and-set on the version, so two saves at once cannot both win. Owners and admins only,
  like staff settings. The calendar number is the id the booking screens already use.
- CN4. **An edit never moves or cancels bookings.** Existing bookings stay as they are when hours, buffer or notice
  change.
- CN6. **Start times can step by a set interval.** 0086 also adds `slot_interval_minutes` (5 to 240, or null) to the
  calendar, following Scheduled's `slot_interval_minutes`. Null keeps today's grid, where starts are one booking length
  apart. With 30, a 3-hour clean can start at 09:00, 09:30, 10:00 and so on, so customers get more choices. Starts are
  still anchored to the start of each working window (after a break too), and overlap and buffer rules are unchanged.
  The interval lives on the calendar, not on the service, so the shared service catalogue (#629) is left alone.
- CN5. **The settings card keeps day keys it does not edit.** It edits on/off, start and end per day, the buffer and
  the notice, and sends any other keys a day already holds (such as breaks from #1255) back unchanged.

## Holding a time while a customer books (#630, Scheduled hold(), 22 Dec 2026)

Replaces SL6 now that the first-release booking list is done and holds are next in the plan.

- HO1. **Uses the 0052 `chatbot_booking_holds` table.** No migration. A hold lasts 60 to 1800 seconds (the table's
  check), 10 minutes unless the caller asks otherwise. It is live while `released_at` is null and `expires_at` is in
  the future. An expired hold simply stops counting; nothing has to clean it up.
- HO2. **Same checks as a booking.** Not in the past, minimum notice, active staff, inside the calendar's and the staff
  member's hours (breaks included), and not over their time off.
- HO3. **A live hold blocks like a confirmed booking.** It blocks its calendar and, with a staff member, that person on
  every calendar, with the calendar buffer. Free times leave it out and list it as busy with no detail. New bookings,
  confirming a waitlisted booking, moves and other holds are all refused over it.
- HO4. **No race between holds and bookings.** Placing a hold takes the same calendar lock and per-staff lock as a
  booking, and every booking write checks live holds under those locks, so a hold and a booking for the same time
  never both land.
- HO5. **Booking with `hold_id` takes the hold over.** The hold must be live and cover exactly the same calendar, staff
  member and times. It does not count against that booking, and the booking releases it in the same transaction, so
  it cannot be used twice. Anything else is 409 "That hold has ended or is for another time. Pick a time again".
  `hold_id` is only for confirming; a waitlist entry with one is refused.
- HO6. **Authenticated staff route and owner booking page.** `holdSlot` and `releaseHold` are mounted through the
  existing booking adapter; no public/guest assistant write authority is enabled. See booking-routes/DECISIONS.md.
- HO7. **Lock-time expiry and company resource ceiling.** Hold acquisition starts its TTL only after the relevant
  locks; conversion checks expiry after locking the hold row, not at request arrival. New holds also acquire a
  company hold lock before calendar/staff locks, enforcing at most 100 live holds across processes. This is temporary
  calendar-resource protection, not a subscription cap.
- HO8. **Current eligibility under lock.** New reservations and their confirmation recheck calendar and staff working hours,
  minimum notice and the start time using the storage clock under the calendar/staff locks. Staff-hours saves/deletes take
  the same staff lock. This preserves the existing notice rule at confirmation; a hold never bypasses a changed policy.
  A conflict leaves the hold untouched; a previously committed exact booking retry still returns its original receipt.

## Repeating cleans (#706 booking side, #630 after-release, 22 Dec 2026)

- RS1. **A repeating clean is a set of ordinary bookings.** `bookSeries` books every visit as its own confirmed
  appointment, so reminders, moves, cancels, invoices and the quote handoff work on each visit unchanged. Migration
  0088 adds `series_id` and `series_index` (1 to 52) to `chatbot_appointments`, and two rows of one company can never
  share a series and visit number. Service agreements, visit generation and dispatch stay with #706; this is only the booking side.
- RS2. **Repeats are every week, fortnight or four weeks, for 2 to 26 visits.** The last visit must start within 364
  days of the first, the same horizon as a move. Calendar months are left out: "the 3rd Tuesday" and "the 31st" need
  rules of their own and owners mostly ask for the three steps above.
- RS3. **Each visit keeps the first visit's local time.** A 9:00 weekly clean stays at 9:00 when the clocks change. A
  visit whose local time does not exist that day, or happens twice, is named as a problem, not shifted, matching how a
  single local start is refused.
- RS4. **All or nothing.** Every visit is checked for notice, working hours (calendar and staff) and time off, and the
  422 names each visit that fails, so the owner can fix them all in one go. Storage then checks every visit for
  clashes and time off under the calendar and staff locks in one transaction; a clash anywhere books nothing and the
  409 names the visits. Booking only the free visits would leave the customer with gaps nobody asked for. The
  PostgreSQL tests confirm this with two series racing for the same times.
- RS5. **A repeat request returns the same series.** The new `series` ledger operation stores the first visit; a
  replay finds the rest through its `series_id`. The same key with a different body is a 409.
- RS6. **Cancelling a series cancels what is still to come.** `cancelSeries` cancels confirmed or waitlisted visits
  that have not started, from a chosen visit number on, one at a time through the ordinary cancel, so each visit gets
  its own status event. Visits already over or already cancelled are left alone.
- RS7. **HTTP routes come next.** This change adds the service and storage only, like holds (HO6). The booking routes
  and the booking assistant pick it up in a follow-up.

- RS8/HO7. A series may not consume or override an individual slot hold. A live hold on any visit (including the same staff member on a different calendar) prevents the entire series, with no booking or request receipt written. PostgreSQL checks holds after acquiring the shared calendar/staff locks and uses the current storage clock, not request-start time. A single booking may still explicitly consume its exactly matching hold. Real race and release tests cover both outcomes.

- HO8. Explicit reservation release locks the exact tenant-owned hold before sampling the storage clock, so expiry while waiting never reports a false release and cannot set a misleading release timestamp. Real PostgreSQL row-lock regression verifies expired and live release outcomes.
